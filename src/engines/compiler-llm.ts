/**
 * 编译器可选 LLM 编排（从 compiler.ts 拆出以遵守单文件 ≤400 行纪律）。
 * 职责：配置门控下调用 LlmEnhancer 润色摘要/要点并校验输出；可选审稿建议去重写入 Error Book。
 * 边界：只做编排与净化；不访问宿主 ctx；任何失败回退确定性并返回 degraded/reason，不抛出。
 * 质量属性：FR-15、UP-07、REL-04、SEC-06。
 */
import type { DraftLlmSuggestion, LlmEnhancer, PageRecord } from "../contracts/ports";
import { sha256Hex } from "../core/hash";
import { sanitizeUntrusted, truncateSafe } from "../core/sanitize";
import { pageKnowledgeBaseId } from "../shared/knowledge-bases";
import type { ErrorBookStore } from "../stores/errorbook-store";

/** 由标题生成 kebab-case 页面 ID（纯 ASCII 不足 3 字符时以标题哈希兜底）。 */
export function slugTitle(title: string): string {
  const ascii = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (ascii.length >= 3 && /^[a-z0-9]/.test(ascii)) return ascii.slice(0, 48);
  return `page-${sha256Hex(title).slice(0, 10)}`;
}

/**
 * 自动 slug 的知识库消歧：目标 ID 未被占用或归属同一知识库时复用；
 * 归属其他知识库时改为 `<slug>-<kbId>`，仍冲突再以确定性哈希后缀兜底，避免跨库更新/迁移。
 */
export function resolveAutoCompilePageId(
  baseSlug: string,
  kbId: string,
  pages: readonly Pick<PageRecord, "pageId" | "kbId" | "type">[],
): string {
  const ownerOf = (id: string): string | undefined => {
    const hit = pages.find((p) => p.pageId === id);
    return hit ? pageKnowledgeBaseId(hit) : undefined;
  };
  const baseOwner = ownerOf(baseSlug);
  if (baseOwner === undefined || baseOwner === kbId) return baseSlug;
  const suffix = `-${kbId}`;
  const scoped = `${baseSlug.slice(0, Math.max(3, 64 - suffix.length))}${suffix}`;
  const scopedOwner = ownerOf(scoped);
  if (scopedOwner === undefined || scopedOwner === kbId) return scoped;
  const hashSuffix = `-${sha256Hex(`${baseSlug}:${kbId}`).slice(0, 6)}`;
  let candidate = `${baseSlug.slice(0, 64 - hashSuffix.length)}${hashSuffix}`;
  for (let attempt = 2; attempt <= 99; attempt += 1) {
    const owner = ownerOf(candidate);
    if (owner === undefined || owner === kbId) return candidate;
    const tail = `-${attempt}`;
    candidate = `${baseSlug.slice(0, 64 - tail.length)}${tail}`;
  }
  return candidate;
}

export interface EnhanceCompileArgs {
  llm?: LlmEnhancer | undefined;
  llmEnabled?: boolean | undefined;
  requested: boolean;
  title: string;
  summary: string;
  facts: string[];
  sources: string[];
  relatedPageIds: string[];
}

export interface EnhanceCompileOutcome {
  summary: string;
  facts: string[];
  degraded: boolean;
  reason?: string;
}

/** 按配置/调用门控执行 LLM 润色；失败或形状不符时整体回退确定性输入。 */
export async function applyLlmEnhancement(
  args: EnhanceCompileArgs,
): Promise<EnhanceCompileOutcome> {
  const fallback = (reason: string): EnhanceCompileOutcome => ({
    summary: args.summary,
    facts: args.facts,
    degraded: true,
    reason,
  });
  if (!args.requested) {
    return { summary: args.summary, facts: args.facts, degraded: false };
  }
  if (args.llmEnabled !== true) return fallback("llm_disabled");
  const llm = args.llm;
  if (!llm?.available) return fallback("llm_unavailable");
  const enhanced = await llm.enhanceCompile({
    title: args.title,
    summary: truncateSafe(args.summary.replace(/\s+/g, " "), 200, "…"),
    facts: args.facts,
    sources: args.sources,
    relatedPageIds: args.relatedPageIds,
  });
  if (!enhanced.ok) return fallback(enhanced.reason);
  const value = enhanced.value;
  let summary = args.summary;
  if (value.summary !== undefined) {
    const next = truncateSafe(
      sanitizeUntrusted(value.summary).replace(/\s+/g, " ").trim(),
      200,
      "…",
    );
    if (next) summary = next;
  }
  let facts = args.facts;
  if (value.facts !== undefined) {
    if (value.facts.length !== args.facts.length) return fallback("facts_shape_mismatch");
    const cleaned = value.facts.map((f) =>
      truncateSafe(sanitizeUntrusted(f).replace(/\s+/g, " ").trim(), 180, "…"),
    );
    if (!cleaned.every((f) => f.length > 0)) return fallback("facts_empty_item");
    facts = cleaned;
  }
  return { summary, facts, degraded: false };
}

export interface ReviewDraftArgs {
  llm?: LlmEnhancer | undefined;
  enabled: boolean;
  pageId: string;
  title: string;
  body: string;
  sources: string[];
  relatedPages: Array<{ pageId: string; summary: string }>;
  errorBook?: ErrorBookStore | undefined;
  nowIso: string;
}

export interface ReviewDraftOutcome {
  degraded: boolean;
  reason?: string;
  suggestions: DraftLlmSuggestion[];
}

/** 可选审稿：llm_content / llm_consistency 作为建议进 Error Book，不阻断确定性通过。 */
export async function reviewCompiledDraft(args: ReviewDraftArgs): Promise<ReviewDraftOutcome> {
  if (!args.enabled) return { degraded: false, suggestions: [] };
  if (!args.llm?.available) return { degraded: true, reason: "llm_unavailable", suggestions: [] };
  const checked = await args.llm.validateDraft({
    pageId: args.pageId,
    title: args.title,
    body: args.body,
    sources: args.sources,
    relatedPages: args.relatedPages,
  });
  if (!checked.ok) return { degraded: true, reason: checked.reason, suggestions: [] };
  const suggestions: DraftLlmSuggestion[] = [];
  const seen = new Set<string>();
  for (const raw of checked.suggestions.slice(0, 8)) {
    const detail = truncateSafe(sanitizeUntrusted(raw.detail), 240, "…").trim();
    if (!detail) continue;
    const errorType: DraftLlmSuggestion["errorType"] =
      raw.errorType === "llm_consistency" ? "llm_consistency" : "llm_content";
    const key = `${errorType}|${detail}`;
    if (seen.has(key)) continue;
    seen.add(key);
    suggestions.push({ errorType, detail });
    args.errorBook?.add(errorType, args.pageId, detail, args.nowIso);
  }
  return { degraded: false, suggestions };
}
