/**
 * Wiki 页面检索（FR-13/FR-06）：结构化关键词打分 + 1–2 hop 图扩散 + 时间衰减 + 证据关联源 + 加权 RRF(k=60)。
 * 职责：供逐轮 recall 与 awiki_memory_search 共用；返回页面条目、预算候选与安全渲染行。
 * 边界：纯计算 + 读取已加载页面；不访问磁盘/宿主；不返回整页正文。
 * 失败模式：空词项/空页面返回空结果；不抛错。
 * 质量属性：FR-06/13、UP-04、SEC-05、REL-04。
 */
import type { PageRecord } from "../contracts/ports";
import type { BudgetCandidate } from "./budget-arbiter";
import { MAX_SUMMARY_CHARS, RRF_WEIGHTS } from "../contracts/constants";
import { normalizeQuery, queryTerms } from "../core/tokenize";
import { sanitizeUntrusted, truncateSafe } from "../core/sanitize";
import { buildCorpusStats, keywordScore } from "../core/page-score";
import { buildAdjacency, graphDiffusion } from "../core/graph";
import { isTemporalQuery, temporalScore } from "../core/temporal";
import { isProceduralQuery } from "../core/query-intent";
import { rrfFuse } from "../core/rrf";
import { pageKnowledgeBaseId } from "../shared/knowledge-bases";
import {
  evaluateApplicability,
  evaluateEligibility,
  inferQueryContext,
  VERSION_MISMATCH_PENALTY,
  type AppliesTo,
  type QueryContext,
} from "../shared/applicability";

export interface WikiSearchItem {
  pageId: string;
  title: string;
  score: number;
  type: string;
  summary: string;
  /** 页面归属知识库（归一化推断）；供 UI 直达知识库阅读器。 */
  kbId?: string;
  /** 页面声明的适用性（若存在）；供工具/前端展示与治理。 */
  appliesTo?: AppliesTo;
  /** 查询上下文与页面 appliesTo 不匹配时的软降权标记。 */
  applicabilityMismatch?: boolean;
  applicabilityReasons?: string[];
}

export interface WikiLine {
  line: string;
  plane: "wiki";
}

/** 程序性查询下技能页的排序加权系数（数学模型 §17）。 */
export const SKILL_TYPE_BOOST = 1.15;

export interface WikiSearchOptions {
  query: string;
  pages: PageRecord[];
  topK: number;
  /** 结果偏移（0 起始）；用于 UI 统一检索分页，默认 0。 */
  offset?: number;
  temporalOn?: boolean;
  evidenceMeta?: Array<{ id: string; score: number }>;
  nowMs?: number;
  /** 查询时点（ISO）；设置后过滤 validFrom 晚于该时点的页面，并用该时点判定 validUntil。 */
  asOf?: string;
  /** 显式查询上下文；省略时由查询文本保守推断语言/版本。 */
  queryContext?: QueryContext;
}

export interface WikiSearchResult {
  items: WikiSearchItem[];
  candidates: BudgetCandidate[];
  lines: Map<string, WikiLine>;
  total: number;
  queryContext?: QueryContext;
  asOf?: string;
  /** 被 as-of/有效期/取代关系硬过滤的页面 ID（仅页面 ID，无正文）。 */
  ineligiblePageIds?: string[];
}

export function searchWikiPages(options: WikiSearchOptions): WikiSearchResult {
  const items: WikiSearchItem[] = [];
  const candidates: BudgetCandidate[] = [];
  const lines = new Map<string, WikiLine>();
  const pages = options.pages;
  const nq = normalizeQuery(options.query);
  const terms = queryTerms(nq.normalized);
  const topK = Math.max(0, Math.floor(options.topK));
  const offset = Math.max(
    0,
    typeof options.offset === "number" && Number.isFinite(options.offset)
      ? Math.floor(options.offset)
      : 0,
  );
  if (pages.length === 0 || terms.length === 0 || topK === 0) {
    return { items, candidates, lines, total: 0 };
  }
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const ineligiblePageIds: string[] = [];
  const activePages = pages.filter((p) => {
    const result = evaluateEligibility(p, options.asOf, nowIso);
    if (!result.eligible) ineligiblePageIds.push(p.pageId);
    return result.eligible;
  });
  if (activePages.length === 0) {
    return {
      items,
      candidates,
      lines,
      total: 0,
      ...(options.asOf ? { asOf: options.asOf } : {}),
      ...(ineligiblePageIds.length > 0 ? { ineligiblePageIds } : {}),
    };
  }
  const queryContext = inferQueryContext(options.query, options.queryContext);
  const fields = activePages.map((p) => ({
    pageId: p.pageId,
    title: p.title,
    aliases: p.aliases,
    tags: p.tags,
    summary: p.summary,
    body: p.body,
  }));
  const stats = buildCorpusStats(fields, terms);
  const kwScores = new Map<string, number>();
  for (const f of fields) {
    const score = keywordScore(f, terms, stats);
    if (score > 0) kwScores.set(f.pageId, score);
  }
  const adjacency = buildAdjacency(activePages.map((p) => ({ pageId: p.pageId, body: p.body })));
  const seeds = new Map(Array.from(kwScores.entries()));
  const graph = new Map(graphDiffusion(seeds, adjacency).map((g) => [g.id, g.score]));
  const temporalOn = options.temporalOn ?? isTemporalQuery(nq.normalized);
  const temporal = new Map<string, number>();
  if (temporalOn) {
    for (const p of activePages) {
      const score = temporalScore(p.updated, nowMs);
      if (score > 0) temporal.set(p.pageId, score);
    }
  }
  const evPage = new Map<string, number>();
  const evidenceHits = options.evidenceMeta ?? [];
  if (evidenceHits.length > 0) {
    // 来源引用形如 `docId#chunkId` 或 `docId#chunkId@sha256`；按首个 `@` 前的基础引用建倒排，
    // 把 命中数 × 页面数 × 来源数 的三重扫描收敛为 O(来源总数 + 命中数)。
    const pagesBySourceBase = new Map<string, string[]>();
    for (const p of activePages) {
      for (const src of p.sources) {
        const at = src.indexOf("@");
        const base = at >= 0 ? src.slice(0, at) : src;
        const pages = pagesBySourceBase.get(base);
        if (pages) pages.push(p.pageId);
        else pagesBySourceBase.set(base, [p.pageId]);
      }
    }
    for (const hit of evidenceHits) {
      for (const pageId of pagesBySourceBase.get(hit.id) ?? []) {
        evPage.set(pageId, Math.max(evPage.get(pageId) ?? 0, hit.score));
      }
    }
  }
  const lanes = [
    {
      name: "keyword",
      weight: RRF_WEIGHTS.keyword,
      candidates: Array.from(kwScores.entries()).map(([id, score]) => ({ id, score })),
    },
    {
      name: "graph",
      weight: RRF_WEIGHTS.graph,
      candidates: graph.size
        ? Array.from(graph.entries()).map(([id, score]) => ({ id, score }))
        : [],
    },
    ...(temporalOn
      ? [
          {
            name: "temporal",
            weight: RRF_WEIGHTS.temporal,
            candidates: Array.from(temporal.entries()).map(([id, score]) => ({ id, score })),
          },
        ]
      : []),
    ...(evPage.size
      ? [
          {
            name: "evidence",
            weight: RRF_WEIGHTS.evidence,
            candidates: Array.from(evPage.entries()).map(([id, score]) => ({ id, score })),
          },
        ]
      : []),
  ].filter((lane) => lane.candidates.length > 0);
  const fusedAll = rrfFuse(lanes);
  const pageById = new Map<string, PageRecord>(activePages.map((p) => [p.pageId, p]));
  const procedural = isProceduralQuery(options.query);
  const adjusted = fusedAll
    .map((item, order) => {
      const page = pageById.get(item.id);
      const check = page
        ? evaluateApplicability(page.appliesTo, queryContext)
        : { mismatch: false, reasons: [] as string[] };
      const applicabilityFactor = check.mismatch ? VERSION_MISMATCH_PENALTY : 1;
      // 程序性查询优先呈现技能页（skill），仅影响排序分数，不打乱同分稳定顺序。
      const skillBoost = procedural && page?.type === "skill" ? SKILL_TYPE_BOOST : 1;
      return {
        ...item,
        order,
        score: Math.round(item.score * applicabilityFactor * skillBoost * 1000) / 1000,
        mismatch: check.mismatch,
        reasons: check.reasons,
      };
    })
    .sort((a, b) => b.score - a.score || a.order - b.order);
  const fused = adjusted.slice(offset, offset + topK);
  for (const item of fused) {
    const page = pageById.get(item.id);
    if (!page) continue;
    const summary = truncateSafe(
      sanitizeUntrusted(page.summary || page.body),
      MAX_SUMMARY_CHARS,
      "…",
    );
    const title = truncateSafe(sanitizeUntrusted(page.title), 80, "…");
    const notice = item.mismatch ? `（适用性提示：${item.reasons.join("；")}）` : "";
    const typeTag = page.type === "skill" ? " [技能]" : "";
    const line = `- [[${page.pageId}]] ${title}${typeTag} — ${summary}${notice}`;
    lines.set(page.pageId, { line, plane: "wiki" });
    candidates.push({
      id: page.pageId,
      score: item.score,
      text: line,
      lane: "rrf",
      rank: candidates.length + 1,
    });
    items.push({
      pageId: page.pageId,
      title: page.title,
      score: item.score,
      type: page.type,
      summary: page.summary,
      kbId: pageKnowledgeBaseId(page),
      ...(page.appliesTo ? { appliesTo: page.appliesTo } : {}),
      ...(item.mismatch ? { applicabilityMismatch: true, applicabilityReasons: item.reasons } : {}),
    });
  }
  return {
    items,
    candidates,
    lines,
    total: adjusted.length,
    ...(Object.keys(queryContext).length > 0 ? { queryContext } : {}),
    ...(options.asOf ? { asOf: options.asOf } : {}),
    ...(ineligiblePageIds.length > 0 ? { ineligiblePageIds } : {}),
  };
}
