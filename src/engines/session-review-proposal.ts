/**
 * Phase 2A 会话复盘候选 → 既有提案记录（ProposalRecord）构建（纯函数）。
 * 职责：按既有页面/提案给出 NEW/MERGE/UPDATE/IGNORE 审核建议，生成带必需章节与 `session:<hash>` 来源的页面提案。
 * 边界：只构造待审提案，不写 Vault、不调用审批；候选正文一律单行净化，禁止注入 Markdown 标题或 wikilink；
 *       已有 pending/committed 同源提案或已覆盖页面时标记 IGNORE/dedupe 不再重复提交。
 * 失败模式：非法候选返回空数组跳过；不抛出。
 * 质量属性：FR-33、FR-34、SEC-03、SEC-04、REL-06。
 */
import type { PageRecord, ProposalRecord } from "../contracts/ports";
import { sha256Hex } from "../core/hash";
import { cleanSessionExperienceText } from "../core/knowledge-clean";
import { sanitizeInlineText } from "../core/sanitize";
import { pageKnowledgeBaseId } from "../shared/knowledge-bases";
import { reviewTerms, validateReviewCandidate, type ReviewCandidate } from "./session-review";

export type ReviewSuggestionAction = "NEW" | "MERGE" | "UPDATE" | "IGNORE";

export interface ReviewProposalDraft {
  candidate: ReviewCandidate;
  proposal: ProposalRecord;
  suggestion: ReviewSuggestionAction;
  relatedPageIds: string[];
  suggestionDetail: string;
  dedupe: boolean;
  dedupeReason?: string;
}

const MAX_RELATED_PAGES = 3;

function safeInline(raw: string, maxChars: number): string {
  // 再次强清洗（脱敏/寒暄过滤/标题与 wikilink 中立化），确保候选字段直传时也不会注入 Markdown 结构。
  const cleaned = cleanSessionExperienceText(raw, { maxChars: maxChars + 16 }).text;
  return sanitizeInlineText(cleaned, maxChars)
    .replace(/^(#{1,6})\s*/, (m) => m.replaceAll("#", "＃"))
    .replace(/\[\[/g, "[ [")
    .replace(/\]\]/g, "] ]");
}

function sameApplies(a: PageRecord["appliesTo"], b: PageRecord["appliesTo"]): boolean {
  return (
    (a?.language ?? "") === (b?.language ?? "") &&
    (a?.versionRange ?? "") === (b?.versionRange ?? "") &&
    (a?.environment ?? "") === (b?.environment ?? "")
  );
}

interface SuggestionResult {
  action: ReviewSuggestionAction;
  relatedPageIds: string[];
  detail: string;
  dedupe: boolean;
  dedupeReason?: string;
}

function suggestAction(
  candidate: ReviewCandidate,
  pageId: string,
  existingPages: readonly PageRecord[],
  existingProposals: readonly ProposalRecord[],
): SuggestionResult {
  const originRef = `session_review:${candidate.candidateId}`;
  const prior = existingProposals.find(
    (p) => p.originRef === originRef && (p.status === "pending" || p.status === "committed"),
  );
  if (prior) {
    return {
      action: "IGNORE",
      relatedPageIds: [prior.targetPageId],
      detail: `同源提案 ${prior.proposalId} 已存在（${prior.status}）`,
      dedupe: true,
      dedupeReason: "duplicate_pending_or_committed",
    };
  }
  const existing = existingPages.find((p) => p.pageId === pageId);
  if (existing) {
    const sources = candidate.evidenceSessionIds.map((id) => `session:${id}`);
    const sameSources =
      existing.sources.length === sources.length &&
      sources.every((src) => existing.sources.includes(src));
    if (sameSources && sameApplies(existing.appliesTo, candidate.applicability)) {
      return {
        action: "IGNORE",
        relatedPageIds: [existing.pageId],
        detail: `页面 ${existing.pageId} 已存在且来源/适用性一致`,
        dedupe: true,
        dedupeReason: "already_covered",
      };
    }
    return {
      action: "UPDATE",
      relatedPageIds: [],
      detail: `已存在同 ID 页面 ${existing.pageId}，建议人工复核后更新`,
      dedupe: false,
    };
  }
  const candidateTerms = reviewTerms(candidate.problem);
  const similar = existingPages
    .filter(
      (p) =>
        !p.supersededBy &&
        !p.archived &&
        pageKnowledgeBaseId(p) === "experience" &&
        p.pageId !== pageId &&
        p.appliesTo?.language === candidate.applicability.language,
    )
    .map((p) => {
      const terms = reviewTerms(`${p.title} ${p.summary}`);
      let shared = 0;
      for (const term of terms) if (candidateTerms.has(term)) shared += 1;
      return { pageId: p.pageId, shared };
    })
    .filter((x) => x.shared >= 2)
    .sort((a, b) => b.shared - a.shared || (a.pageId < b.pageId ? -1 : 1))
    .slice(0, MAX_RELATED_PAGES);
  if (similar.length > 0) {
    const ids = similar.map((s) => s.pageId);
    return {
      action: "MERGE",
      relatedPageIds: ids,
      detail: `与已有经验页 ${ids.join("、")} 主题相近，建议审核合并`,
      dedupe: false,
    };
  }
  return { action: "NEW", relatedPageIds: [], detail: "未发现同源或相近经验页", dedupe: false };
}

function buildBody(
  candidate: ReviewCandidate,
  sources: string[],
  relatedPageIds: string[],
  suggestion: SuggestionResult,
): string {
  const problem = safeInline(candidate.problem, 260);
  const solution = safeInline(candidate.solution, 520);
  const app = candidate.applicability;
  const appLines = [
    `- language: ${app.language}`,
    ...(app.versionRange ? [`- versionRange: ${app.versionRange}`] : []),
    ...(app.environment ? [`- environment: ${app.environment}`] : []),
  ];
  const relatedLines =
    relatedPageIds.length > 0 ? relatedPageIds.map((id) => `- [[${id}]]`) : ["- 暂无相关页面"];
  return [
    "## Problem",
    problem,
    "",
    "## Solution",
    solution,
    "",
    "## Key Facts",
    `- 问题：${safeInline(problem, 120)}`,
    `- 方案：${safeInline(solution, 160)}`,
    `- 置信度：${candidate.confidence}（基于 ${candidate.sessionCount} 个已结束会话的确定性交叉引用，相似度 ${candidate.similarity.toFixed(3)}）`,
    `- 审核建议：${suggestion.action}（${suggestion.detail}）`,
    `- 会话证据：${sources.join("、")}`,
    "",
    "## Applicability",
    ...appLines,
    "",
    "## Related Pages",
    ...relatedLines,
    "",
    "## Related Sources",
    ...sources.map((src) => `- ${src}`),
    "",
  ].join("\n");
}

/** 构建会话复盘提案草稿；返回顺序与输入候选一致（去重跳过由调用方按 dedupe 处理）。 */
export function buildSessionReviewProposals(input: {
  candidates: readonly ReviewCandidate[];
  existingPages: readonly PageRecord[];
  existingProposals: readonly ProposalRecord[];
  nowIso: string;
  expiresAt: string;
}): ReviewProposalDraft[] {
  const drafts: ReviewProposalDraft[] = [];
  for (const candidate of input.candidates) {
    if (validateReviewCandidate(candidate)) continue;
    const pageId = `exp-${candidate.candidateId}`;
    const suggestion = suggestAction(
      candidate,
      pageId,
      input.existingPages,
      input.existingProposals,
    );
    const sources = candidate.evidenceSessionIds.map((id) => `session:${id}`);
    const problem = safeInline(candidate.problem, 260);
    const solution = safeInline(candidate.solution, 520);
    // 清洗后信息量不足（纯寒暄/占位/空内容）的候选不得入库，直接跳过。
    if (!problem || !solution) continue;
    const title = safeInline(`会话复盘：${problem}`, 72);
    const body = buildBody(
      { ...candidate, problem, solution },
      sources,
      suggestion.relatedPageIds,
      suggestion,
    );
    const tags = ["session-review", candidate.applicability.language].filter(
      (tag, i, arr): tag is string => Boolean(tag) && arr.indexOf(tag) === i,
    );
    const summary = safeInline(
      `会话复盘（${candidate.confidence}，建议 ${suggestion.action}）：${problem}`,
      200,
    );
    const proposal: ProposalRecord = {
      proposalId: `p-${sha256Hex(`session_review|${candidate.candidateId}|${input.nowIso}`).slice(0, 16)}`,
      kind: "page",
      targetPageId: pageId,
      baseSha256: null,
      patch: {
        operation: "create",
        kbId: "experience",
        title,
        type: "concept",
        aliases: [],
        tags,
        summary,
        body,
        sources,
        appliesTo: candidate.applicability,
      },
      sources,
      summary,
      origin: "session_review",
      originRef: `session_review:${candidate.candidateId}`,
      status: "pending",
      createdAt: input.nowIso,
      expiresAt: input.expiresAt,
      kbId: "experience",
    };
    drafts.push({
      candidate,
      proposal,
      suggestion: suggestion.action,
      relatedPageIds: suggestion.relatedPageIds,
      suggestionDetail: suggestion.detail,
      dedupe: suggestion.dedupe,
      ...(suggestion.dedupeReason ? { dedupeReason: suggestion.dedupeReason } : {}),
    });
  }
  return drafts;
}
