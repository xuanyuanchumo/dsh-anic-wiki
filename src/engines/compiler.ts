/**
 * 确定性编译与 5 类校验器（数学模型 §9.1）。
 * 职责：从证据/摘要生成页面提案；校验 frontmatter、三节、链接/引用、索引、stale 来源。
 * 边界：默认不调用 LLM；校验失败不产生可批准提案；不直接写 Vault。
 * 失败模式：校验不通过返回 errors 并写入 Error Book（若注入）；无静默通过。
 * 质量属性：FR-13/15/16、UP-07、REL-04、SEC-06。
 */
import type {
  DraftLlmSuggestion,
  LlmEnhancer,
  PageRecord,
  ProposalRecord,
  WikiStore,
} from "../contracts/ports";
import { DomainError } from "../contracts/errors";
import { MAX_PAGE_BYTES } from "../contracts/constants";
import { sha256Hex } from "../core/hash";
import { extractWikilinks } from "../core/graph";
import { sanitizeUntrusted, truncateSafe } from "../core/sanitize";
import { serializeFrontmatter } from "../core/frontmatter";
import type { ErrorBookStore } from "../stores/errorbook-store";
import { errorIdOf } from "../stores/errorbook-store";
import type { ProposalStore } from "../stores/proposal-store";
import { applyLlmEnhancement, reviewCompiledDraft, slugTitle } from "./compiler-llm";

export const PAGE_TYPES = [
  "entity",
  "concept",
  "comparison",
  "project",
  "query",
  "daily",
  "other",
] as const;
const REF_RE = /^[a-f0-9]{16}#[0-9]+(?:@[a-f0-9]{16})?$/;
const WIKILINK_REF_RE = /^\[\[([a-z0-9][a-z0-9-_]{0,63})\]\]$/;
const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

export interface ValidationIssue {
  errorType:
    | "incomplete_page"
    | "dangling_link"
    | "malformed_ref"
    | "unseen_overwrite"
    | "index_inconsistent"
    | "stale_source";
  pageId: string;
  detail: string;
  errorId: string;
}

export interface PageDraftInput {
  pageId: string;
  title: string;
  type: PageRecord["type"];
  aliases?: string[];
  tags?: string[];
  summary?: string;
  body: string;
  sources: string[];
}

export interface ValidateOptions {
  allPageIds?: string[];
  indexContent?: string;
  currentSha256?: string | null;
  baseSha256?: string | null;
  checkSource?: (
    docId: string,
    chunkId: number,
    expectedHash?: string,
  ) => Promise<boolean> | boolean;
}

function issue(
  errorType: ValidationIssue["errorType"],
  pageId: string,
  detail: string,
): ValidationIssue {
  return { errorType, pageId, detail, errorId: errorIdOf(errorType, pageId, detail) };
}

/** 生成页面 Markdown（供校验与提交一致性）。 */
export function renderPageMarkdown(draft: PageDraftInput, nowIso: string): string {
  const data: Record<string, unknown> = {
    pageId: draft.pageId,
    type: draft.type,
    title: draft.title,
    aliases: draft.aliases ?? [],
    tags: draft.tags ?? [],
    summary: draft.summary ?? "",
    sources: draft.sources,
    updated: nowIso,
    contentHash: sha256Hex(draft.body),
    schemaVersion: 1,
  };
  return serializeFrontmatter(data, draft.body, [
    "pageId",
    "type",
    "title",
    "aliases",
    "tags",
    "summary",
    "sources",
    "updated",
    "contentHash",
    "schemaVersion",
  ]);
}

/** 5 类确定性校验；返回全部问题，不提前短路。 */
export async function validatePageDraft(
  draft: PageDraftInput,
  options: ValidateOptions = {},
): Promise<ValidationIssue[]> {
  const issues: ValidationIssue[] = [];
  const pageId = draft.pageId;
  if (!PAGE_ID_RE.test(pageId)) issues.push(issue("malformed_ref", pageId, "pageId 非 kebab-case"));
  if (Buffer.byteLength(draft.body, "utf8") > MAX_PAGE_BYTES)
    issues.push(issue("incomplete_page", pageId, "body 超过 256 KiB"));
  const needsSections = draft.type !== "daily" && draft.type !== "query";
  if (!draft.title.trim()) issues.push(issue("incomplete_page", pageId, "title 为空"));
  if (!PAGE_TYPES.includes(draft.type))
    issues.push(issue("incomplete_page", pageId, `未知页面类型 ${String(draft.type)}`));
  if (needsSections) {
    if (draft.sources.length === 0) issues.push(issue("incomplete_page", pageId, "sources 为空"));
    for (const section of ["## Key Facts", "## Related Pages", "## Related Sources"]) {
      if (!draft.body.includes(section))
        issues.push(issue("incomplete_page", pageId, `缺少必需章节 ${section}`));
    }
  }
  const known = new Set(options.allPageIds ?? []);
  known.add(pageId);
  for (const target of extractWikilinks(draft.body)) {
    if (!known.has(target)) issues.push(issue("dangling_link", pageId, `链接目标不存在 ${target}`));
  }
  for (const src of draft.sources) {
    const wl = WIKILINK_REF_RE.exec(src);
    if (wl) {
      if (!known.has(wl[1] ?? ""))
        issues.push(issue("dangling_link", pageId, `sources 链接目标不存在 ${wl[1] ?? ""}`));
      continue;
    }
    const m = REF_RE.exec(src);
    if (!m) {
      issues.push(issue("malformed_ref", pageId, `来源引用格式非法 ${src.slice(0, 80)}`));
      continue;
    }
    const [docPart, rest] = src.split("#");
    const [chunkPart, hashPart] = (rest ?? "").split("@");
    const docId = docPart ?? "";
    const chunkId = Number(chunkPart);
    if (options.checkSource && !(await options.checkSource(docId, chunkId, hashPart))) {
      issues.push(issue("stale_source", pageId, `来源不存在或已过期 ${docId}#${chunkId}`));
    }
  }
  if (options.baseSha256 !== undefined && options.baseSha256 !== null) {
    if (options.currentSha256 === null || options.currentSha256 === undefined) {
      issues.push(issue("unseen_overwrite", pageId, "更新提案目标页面不存在"));
    } else if (options.currentSha256 !== options.baseSha256) {
      issues.push(issue("unseen_overwrite", pageId, "baseSha256 与当前页面不一致"));
    }
  } else if (options.baseSha256 === null && options.currentSha256) {
    issues.push(issue("unseen_overwrite", pageId, "新建提案与已存在页面冲突"));
  }
  if (
    options.indexContent !== undefined &&
    needsSections &&
    !options.indexContent.includes(`[[${pageId}]]`)
  ) {
    issues.push(issue("index_inconsistent", pageId, "index.md 缺少该页面条目"));
  }
  return issues;
}

export interface CompileInput {
  summary?: string;
  evidence?: Array<{ docId: string; chunkId: number; content: string; headingPath?: string }>;
  targetPageId?: string;
  title?: string;
  type?: PageRecord["type"];
  aliases?: string[];
  tags?: string[];
  relatedPageIds?: string[];
  /** 是否请求宿主 LLM 增强（默认 false；仅在 llmEnabled 且 llm 端口可用时生效）。 */
  useLlm?: boolean;
}

export interface CompileResult {
  ok: boolean;
  proposal?: ProposalRecord;
  validation: { ok: boolean; errors: ValidationIssue[] };
  degraded?: boolean;
  llmReason?: string;
  llmSuggestions?: DraftLlmSuggestion[];
}

export interface CompilerDeps {
  wiki: WikiStore;
  proposals: ProposalStore;
  errorBook?: ErrorBookStore;
  now: () => Date;
  idFactory: (prefix: string) => string;
  /** 可选宿主 LLM 增强端口（默认缺省 = 纯确定性编译）。 */
  llm?: LlmEnhancer;
  /** 配置门控 compilation.llm.enabled（默认 false）；函数形式用于 volatile 即时读取。 */
  llmEnabled?: boolean | (() => boolean);
}

export class CompilerEngine {
  constructor(private readonly deps: CompilerDeps) {}
  private llmEnabled(): boolean {
    const raw = this.deps.llmEnabled;
    return typeof raw === "function" ? raw() === true : raw === true;
  }
  async compile(input: CompileInput): Promise<CompileResult> {
    const now = this.deps.now();
    const pages = await this.deps.wiki.listPages();
    let summary = sanitizeUntrusted(input.summary ?? "").trim();
    const title = truncateSafe(
      (input.title ?? summary.split("\n")[0] ?? "").trim() || "Untitled Page",
      80,
      "…",
    );
    const pageId = input.targetPageId ?? slugTitle(title);
    const existing = pages.find((p) => p.pageId === pageId);
    const evidence = (input.evidence ?? []).slice(0, 12);
    const refs = evidence.map((e) => `${e.docId}#${e.chunkId}`);
    let factTexts = evidence.map((e) =>
      truncateSafe(sanitizeUntrusted(e.content.replace(/\s+/g, " ").trim()), 180, "…"),
    );
    if (factTexts.length === 0 && summary)
      factTexts.push(truncateSafe(summary.replace(/\s+/g, " "), 240, "…"));
    const related = (input.relatedPageIds ?? []).filter(
      (id) => pages.some((p) => p.pageId === id) && id !== pageId,
    );
    const type = input.type ?? (evidence.length > 0 ? "concept" : "other");

    const llmRequestedAllowed = this.llmEnabled();
    const enhanced = await applyLlmEnhancement({
      llm: this.deps.llm,
      llmEnabled: llmRequestedAllowed,
      requested: input.useLlm === true,
      title,
      summary,
      facts: factTexts,
      sources: refs,
      relatedPageIds: related,
    });
    summary = enhanced.summary;
    factTexts = enhanced.facts;
    let degraded = enhanced.degraded;
    let llmReason = enhanced.reason;
    const llmRequested = input.useLlm === true && llmRequestedAllowed;
    if (evidence.length === 0 && factTexts.length === 1 && summary)
      factTexts[0] = truncateSafe(summary.replace(/\s+/g, " "), 240, "…");
    const facts = factTexts.map((text, index) => {
      const e = evidence[index];
      return e ? `- ${text} [kb:${e.docId}#${e.chunkId}]` : `- ${text}`;
    });
    const body = [
      "## Key Facts",
      ...(facts.length ? facts : ["- （待补充）"]),
      "",
      "## Related Pages",
      ...(related.length ? related.map((id) => `- [[${id}]]`) : ["- （无）"]),
      "",
      "## Related Sources",
      ...(refs.length ? refs.map((r) => `- [kb:${r}]`) : ["- （无）"]),
      "",
    ].join("\n");
    const draft: PageDraftInput = {
      pageId,
      title,
      type,
      aliases: input.aliases ?? [],
      tags: input.tags ?? [],
      summary: truncateSafe(summary.replace(/\s+/g, " "), 200, "…"),
      body,
      sources: refs,
    };
    const indexContent = await this.deps.wiki.readIndex();
    const errors = await validatePageDraft(draft, {
      allPageIds: pages.map((p) => p.pageId),
      ...(indexContent !== undefined ? { indexContent } : {}),
      baseSha256: existing?.sha256 ?? null,
      currentSha256: existing?.sha256 ?? null,
    });
    const filtered = errors.filter((e) => e.errorType !== "index_inconsistent");
    if (filtered.length > 0) {
      if (this.deps.errorBook) {
        for (const err of filtered) {
          this.deps.errorBook.add(err.errorType, err.pageId, err.detail, now.toISOString());
        }
      }
      return {
        ok: false,
        validation: { ok: false, errors: filtered },
        ...(degraded ? { degraded: true } : {}),
        ...(llmReason ? { llmReason } : {}),
      };
    }
    const created = now.toISOString();
    let llmSuggestions: DraftLlmSuggestion[] = [];
    if (llmRequested && !degraded) {
      const relatedPages = pages
        .filter((p) => p.pageId !== pageId)
        .slice(0, 8)
        .map((p) => ({ pageId: p.pageId, summary: p.summary || p.title }));
      const review = await reviewCompiledDraft({
        llm: this.deps.llm,
        enabled: true,
        pageId,
        title,
        body,
        sources: refs,
        relatedPages,
        errorBook: this.deps.errorBook,
        nowIso: created,
      });
      if (review.degraded) {
        degraded = true;
        llmReason = review.reason;
      }
      llmSuggestions = review.suggestions;
    }
    const proposal: ProposalRecord = {
      proposalId: this.deps.idFactory("p"),
      kind: "page",
      targetPageId: pageId,
      baseSha256: existing?.sha256 ?? null,
      patch: {
        operation: existing ? "update" : "create",
        title,
        type,
        aliases: draft.aliases ?? [],
        tags: draft.tags ?? [],
        summary: draft.summary ?? "",
        body,
        sources: refs,
      },
      sources: refs,
      summary: draft.summary || title,
      origin: "compile",
      originRef: sha256Hex(`${pageId}:${created}`).slice(0, 16),
      status: "pending",
      createdAt: created,
      expiresAt: new Date(now.getTime() + 7 * 86_400_000).toISOString(),
    };
    await this.deps.proposals.save(proposal);
    return {
      ok: true,
      proposal,
      validation: { ok: true, errors: [] },
      ...(degraded ? { degraded: true } : {}),
      ...(llmReason ? { llmReason } : {}),
      ...(llmSuggestions.length > 0 ? { llmSuggestions } : {}),
    };
  }

  /** 读取索引中的证据片段并编译（供 awiki_compile 使用）。 */
  async compileFromChunks(input: {
    docId: string;
    chunkIds: number[];
    summary?: string;
    targetPageId?: string;
    useLlm?: boolean;
    wikiIndex: {
      getChunk: (
        docId: string,
        chunkId: number,
      ) => Promise<{ content: string; contentHash: string; headingPath: string } | undefined>;
    };
  }): Promise<CompileResult> {
    const evidence: NonNullable<CompileInput["evidence"]> = [];
    for (const chunkId of input.chunkIds.slice(0, 12)) {
      const chunk = await input.wikiIndex.getChunk(input.docId, chunkId);
      if (chunk)
        evidence.push({
          docId: input.docId,
          chunkId,
          content: chunk.content,
          headingPath: chunk.headingPath,
        });
    }
    if (input.chunkIds.length > 0 && evidence.length === 0) {
      throw new DomainError(
        "AW_NOT_FOUND",
        "未找到指定证据片段",
        "先调用 awiki_search 确认 docId/chunkId",
      );
    }
    return this.compile({
      ...(input.summary ? { summary: input.summary } : {}),
      ...(input.targetPageId ? { targetPageId: input.targetPageId } : {}),
      ...(input.useLlm ? { useLlm: true } : {}),
      evidence,
    });
  }
}
