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
import { rrfFuse } from "../core/rrf";

export interface WikiSearchItem {
  pageId: string;
  title: string;
  score: number;
  type: string;
  summary: string;
}

export interface WikiLine {
  line: string;
  plane: "wiki";
}

export interface WikiSearchOptions {
  query: string;
  pages: PageRecord[];
  topK: number;
  temporalOn?: boolean;
  evidenceMeta?: Array<{ id: string; score: number }>;
  nowMs?: number;
}

export interface WikiSearchResult {
  items: WikiSearchItem[];
  candidates: BudgetCandidate[];
  lines: Map<string, WikiLine>;
  total: number;
}

export function searchWikiPages(options: WikiSearchOptions): WikiSearchResult {
  const items: WikiSearchItem[] = [];
  const candidates: BudgetCandidate[] = [];
  const lines = new Map<string, WikiLine>();
  const pages = options.pages;
  const nq = normalizeQuery(options.query);
  const terms = queryTerms(nq.normalized);
  const topK = Math.max(0, Math.floor(options.topK));
  if (pages.length === 0 || terms.length === 0 || topK === 0) {
    return { items, candidates, lines, total: 0 };
  }
  const fields = pages.map((p) => ({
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
  const adjacency = buildAdjacency(pages.map((p) => ({ pageId: p.pageId, body: p.body })));
  const seeds = new Map(Array.from(kwScores.entries()));
  const graph = new Map(graphDiffusion(seeds, adjacency).map((g) => [g.id, g.score]));
  const temporalOn = options.temporalOn ?? isTemporalQuery(nq.normalized);
  const nowMs = options.nowMs ?? Date.now();
  const temporal = new Map<string, number>();
  if (temporalOn) {
    for (const p of pages) {
      const score = temporalScore(p.updated, nowMs);
      if (score > 0) temporal.set(p.pageId, score);
    }
  }
  const evPage = new Map<string, number>();
  for (const hit of options.evidenceMeta ?? []) {
    for (const p of pages) {
      if (p.sources.some((src) => src === hit.id || src.startsWith(`${hit.id}@`))) {
        evPage.set(p.pageId, Math.max(evPage.get(p.pageId) ?? 0, hit.score));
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
  const fused = fusedAll.slice(0, topK);
  const pageById = new Map<string, PageRecord>(pages.map((p) => [p.pageId, p]));
  for (const item of fused) {
    const page = pageById.get(item.id);
    if (!page) continue;
    const summary = truncateSafe(
      sanitizeUntrusted(page.summary || page.body),
      MAX_SUMMARY_CHARS,
      "…",
    );
    const title = truncateSafe(sanitizeUntrusted(page.title), 80, "…");
    const line = `- [[${page.pageId}]] ${title} — ${summary}`;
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
    });
  }
  return { items, candidates, lines, total: fusedAll.length };
}
