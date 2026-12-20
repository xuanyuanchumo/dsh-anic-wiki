/**
 * 确定性编译与 5 类校验器（数学模型 §9.1）。
 * 职责：从证据/摘要生成页面提案；自动选页（k≤5）、抽取要点、校验并产出可批准提案。
 * 边界：默认不调用 LLM；校验失败不产生可批准提案；不直接写 Vault。
 * 失败模式：校验不通过返回 errors 并写入 Error Book（若注入）；无静默通过。
 * 质量属性：FR-13/15/16、UP-07、REL-04、SEC-06。
 */
import type {
  DraftLlmSuggestion,
  LexicalIndex,
  LlmEnhancer,
  PageRecord,
  ProposalRecord,
  WikiStore,
} from "../contracts/ports";
import { DomainError } from "../contracts/errors";
import { sha256Hex } from "../core/hash";
import { sanitizeInlineText, sanitizeUntrusted, truncateSafe } from "../core/sanitize";
import {
  inferLegacyKnowledgeBaseId,
  normalizeKnowledgeBaseId,
  pageKnowledgeBaseId,
} from "../shared/knowledge-bases";
import { normalizeIsoTimestamp, validateAppliesTo } from "../shared/applicability";
import type { ErrorBookStore } from "../stores/errorbook-store";
import type { ProposalStore } from "../stores/proposal-store";
import {
  applyLlmEnhancement,
  resolveAutoCompilePageId,
  reviewCompiledDraft,
  slugTitle,
} from "./compiler-llm";
import {
  deriveHeadingTitle,
  extractEvidenceFacts,
  formatCitationRef,
  formatEvidenceRef,
  MAX_SUMMARY_FACT_CHARS,
  type CompileEvidence,
} from "./compiler-facts";
import { SELECT_PAGES_MAX, selectRelatedPages } from "./compiler-select";
import {
  cleanLabels,
  type CompileFromChunksInput,
  type CompileInput,
  type CompileResult,
} from "./compiler-types";
export type { CompileInput, CompileResult } from "./compiler-types";
import {
  PAGE_TYPES,
  renderPageMarkdown,
  validatePageDraft,
  type PageDraftInput,
  type ValidateOptions,
  type ValidationIssue,
} from "./compiler-validation";

export { PAGE_TYPES, renderPageMarkdown, validatePageDraft };
export type { PageDraftInput, ValidateOptions, ValidationIssue };

export interface CompilerDeps {
  wiki: WikiStore;
  proposals: ProposalStore;
  errorBook?: ErrorBookStore;
  now: () => Date;
  idFactory: (prefix: string) => string;
  /** 可选证据索引：编译期校验来源存在性/内容哈希一致性（stale_source）。 */
  index?: Pick<LexicalIndex, "getChunk">;
  /** 可选宿主 LLM 增强端口（默认缺省 = 纯确定性编译）。 */
  llm?: LlmEnhancer;
  /** 配置门控 compilation.llm.enabled（默认 false）；函数形式用于 volatile 即时读取。 */
  llmEnabled?: boolean | (() => boolean);
  /** 新建页面的默认知识库（函数形式实时读取配置；非法/缺省按页面类型推断）。 */
  defaultKbId?: () => string;
}

export class CompilerEngine {
  constructor(private readonly deps: CompilerDeps) {}
  private llmEnabled(): boolean {
    const raw = this.deps.llmEnabled;
    return typeof raw === "function" ? raw() === true : raw === true;
  }

  private sourceChecker():
    | ((docId: string, chunkId: number, expectedHash?: string) => Promise<boolean>)
    | undefined {
    const index = this.deps.index;
    if (!index) return undefined;
    return async (docId, chunkId, expectedHash) => {
      const chunk = await index.getChunk(docId, chunkId);
      if (!chunk) return false;
      return !expectedHash || chunk.contentHash.slice(0, 16) === expectedHash.toLowerCase();
    };
  }

  async compile(input: CompileInput): Promise<CompileResult> {
    const now = this.deps.now();
    const pages = await this.deps.wiki.listPages();
    const rawSummary = sanitizeUntrusted(input.summary ?? "").trim();
    const evidence = (input.evidence ?? []).slice(0, 12);
    const refs = evidence.map(formatEvidenceRef);
    const extracted = extractEvidenceFacts(evidence, rawSummary);
    let factTexts = [...extracted.facts];
    const factSources = [...extracted.sources];
    let summary = rawSummary;
    if (!summary && factTexts[0]) summary = factTexts[0];
    const explicitTitle = truncateSafe(sanitizeInlineText(input.title ?? "", 160), 80, "…");
    const summaryTitle = truncateSafe(
      sanitizeInlineText(rawSummary.split(/\r?\n/)[0] ?? "", 160),
      80,
      "…",
    );
    const factTitle = truncateSafe(sanitizeInlineText(factTexts[0] ?? "", 160), 80, "…");
    const title =
      explicitTitle || summaryTitle || deriveHeadingTitle(evidence) || factTitle || "Untitled Page";
    const type =
      input.type ??
      (evidence.length > 0 ? "concept" : rawSummary || factTexts.length > 0 ? "query" : "other");
    const configuredDefault = normalizeKnowledgeBaseId(this.deps.defaultKbId?.());
    const requestedKb = normalizeKnowledgeBaseId(input.kbId);
    const baseSlug = slugTitle(title);
    let pageId = input.targetPageId ?? baseSlug;
    if (!input.targetPageId) {
      const desiredKb = requestedKb ?? configuredDefault ?? inferLegacyKnowledgeBaseId(type);
      pageId = resolveAutoCompilePageId(baseSlug, desiredKb, pages);
    }
    const existing = pages.find((p) => p.pageId === pageId);
    const kbId =
      requestedKb ??
      (existing
        ? pageKnowledgeBaseId(existing)
        : (configuredDefault ?? inferLegacyKnowledgeBaseId(type)));
    const explicitRelated = input.relatedPageIds ?? [];
    for (const relId of explicitRelated) {
      if (relId === pageId) {
        throw new DomainError(
          "AW_BAD_REQUEST",
          `relatedPageIds 不能包含目标页面自身：${relId}`,
          "移除与目标页面相同的关联页面 ID",
        );
      }
      const rel = pages.find((p) => p.pageId === relId);
      if (!rel) {
        throw new DomainError(
          "AW_BAD_REQUEST",
          `relatedPageIds 含不存在的页面：${relId}`,
          "先确认关联页面 ID 已存在，再重新编译",
        );
      }
      if (pageKnowledgeBaseId(rel) !== kbId) {
        throw new DomainError(
          "AW_BAD_REQUEST",
          `relatedPageIds 含跨库页面：${relId}`,
          `仅允许 ${kbId} 知识库内的页面作为显式关联页`,
        );
      }
    }
    const related = selectRelatedPages({
      pages,
      kbId,
      excludePageId: pageId,
      query: [title, summary, ...factTexts].join(" "),
      ...(explicitRelated.length > 0 ? { explicitPageIds: explicitRelated } : {}),
      max: SELECT_PAGES_MAX,
    });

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
    factTexts = [...enhanced.facts];
    let degraded = enhanced.degraded;
    let llmReason = enhanced.reason;
    const llmRequested = input.useLlm === true && llmRequestedAllowed;
    if (evidence.length === 0 && factTexts.length > 0 && summary) {
      factTexts[0] = truncateSafe(summary.replace(/\s+/g, " "), MAX_SUMMARY_FACT_CHARS, "…");
    }
    const facts = factTexts.map((text, index) => {
      const source = factSources[index];
      return source ? `- ${text} [kb:${formatCitationRef(source)}]` : `- ${text}`;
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
      kbId,
      title,
      type,
      aliases: cleanLabels(input.aliases),
      tags: cleanLabels(input.tags),
      summary: truncateSafe(summary.replace(/\s+/g, " "), 200, "…"),
      body,
      sources: refs,
      ...(input.appliesTo !== undefined
        ? { appliesTo: input.appliesTo }
        : existing?.appliesTo
          ? { appliesTo: existing.appliesTo }
          : {}),
      ...(input.validFrom !== undefined
        ? { validFrom: input.validFrom }
        : existing?.validFrom
          ? { validFrom: existing.validFrom }
          : {}),
      ...(input.validUntil !== undefined
        ? { validUntil: input.validUntil }
        : existing?.validUntil
          ? { validUntil: existing.validUntil }
          : {}),
      ...(input.supersededBy !== undefined
        ? { supersededBy: input.supersededBy }
        : existing?.supersededBy
          ? { supersededBy: existing.supersededBy }
          : {}),
    };
    const indexContent = await this.deps.wiki.readIndex();
    const checkSource = this.sourceChecker();
    const errors = await validatePageDraft(draft, {
      allPageIds: pages.map((p) => p.pageId),
      ...(indexContent !== undefined ? { indexContent } : {}),
      ...(checkSource ? { checkSource } : {}),
      baseSha256: existing?.sha256 ?? null,
      currentSha256: existing?.sha256 ?? null,
      ...(existing && existing.sources.length > 0
        ? {
            existingSources: input.allowReplaceSourcesOfDocId
              ? existing.sources.filter(
                  (src) => !src.startsWith(`${input.allowReplaceSourcesOfDocId}#`),
                )
              : existing.sources,
          }
        : {}),
    });
    // 受管 index.md 在原子提交时重建；编译阶段只保留内容/来源/链接类校验（索引一致性由 awiki_lint 复核）。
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
        relatedPageIds: related,
        ...(degraded ? { degraded: true } : {}),
        ...(llmReason ? { llmReason } : {}),
      };
    }
    const created = now.toISOString();
    let llmSuggestions: DraftLlmSuggestion[] = [];
    if (llmRequested && !degraded) {
      const byId = new Map(pages.map((p) => [p.pageId, p]));
      const relatedPages = related
        .map((id) => byId.get(id))
        .filter((p): p is PageRecord => Boolean(p))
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
        kbId,
        title,
        type,
        aliases: draft.aliases ?? [],
        tags: draft.tags ?? [],
        summary: draft.summary ?? "",
        body,
        sources: refs,
        ...(draft.appliesTo
          ? { appliesTo: validateAppliesTo(draft.appliesTo).value ?? draft.appliesTo }
          : {}),
        ...(draft.validFrom
          ? { validFrom: normalizeIsoTimestamp(draft.validFrom) ?? draft.validFrom }
          : {}),
        ...(draft.validUntil
          ? { validUntil: normalizeIsoTimestamp(draft.validUntil) ?? draft.validUntil }
          : {}),
        ...(draft.supersededBy ? { supersededBy: draft.supersededBy } : {}),
      },
      kbId,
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
      relatedPageIds: related,
      ...(degraded ? { degraded: true } : {}),
      ...(llmReason ? { llmReason } : {}),
      ...(llmSuggestions.length > 0 ? { llmSuggestions } : {}),
    };
  }

  /** 读取索引中的证据片段并编译（供 awiki_compile 使用）。 */
  async compileFromChunks(input: CompileFromChunksInput): Promise<CompileResult> {
    if (input.chunkIds.length > 12) {
      throw new DomainError(
        "AW_BAD_REQUEST",
        "chunkIds 单次最多 12 个",
        "减少证据片段或分多次编译",
      );
    }
    const evidence: CompileEvidence[] = [];
    const ids = Array.from(new Set(input.chunkIds));
    const missing: number[] = [];
    for (const chunkId of ids) {
      const chunk = await input.wikiIndex.getChunk(input.docId, chunkId);
      if (chunk) {
        evidence.push({
          docId: input.docId,
          chunkId,
          content: chunk.content,
          headingPath: chunk.headingPath,
          contentHash: chunk.contentHash,
        });
      } else {
        missing.push(chunkId);
      }
    }
    if (missing.length > 0) {
      const preview = missing.slice(0, 5).join(", ");
      throw new DomainError(
        "AW_NOT_FOUND",
        `未找到指定证据片段：${preview}${missing.length > 5 ? ` 等 ${missing.length} 个` : ""}`,
        "先调用 awiki_search 确认 docId/chunkId 全部存在",
      );
    }
    return this.compile({
      ...(input.summary ? { summary: input.summary } : {}),
      ...(input.targetPageId ? { targetPageId: input.targetPageId } : {}),
      ...(input.title ? { title: input.title } : {}),
      ...(input.type ? { type: input.type } : {}),
      ...(input.aliases ? { aliases: input.aliases } : {}),
      ...(input.tags ? { tags: input.tags } : {}),
      ...(input.relatedPageIds ? { relatedPageIds: input.relatedPageIds } : {}),
      ...(input.useLlm ? { useLlm: true } : {}),
      ...(input.kbId ? { kbId: input.kbId } : {}),
      ...(input.appliesTo !== undefined ? { appliesTo: input.appliesTo } : {}),
      ...(input.validFrom !== undefined ? { validFrom: input.validFrom } : {}),
      ...(input.validUntil !== undefined ? { validUntil: input.validUntil } : {}),
      ...(input.supersededBy !== undefined ? { supersededBy: input.supersededBy } : {}),
      ...(input.replaceDocumentSources ? { allowReplaceSourcesOfDocId: input.docId } : {}),
      evidence,
    });
  }
}
