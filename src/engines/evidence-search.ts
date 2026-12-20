/**
 * 证据检索（词法 + 可选向量 lane 混合）：供 recall、awiki_search、memory_search 共用。
 * 职责：词法 TopK+1 截断标记；hybrid/auto 时调用注入的 VectorLane 并以 RRF(k=60) 融合；不可用/异常显式降级 vector。
 * 边界：只读索引；不访问宿主；不改变无向量时的词法排序与分数；向量调用异常隔离为降级。
 * 失败模式：向量 lane 抛错或缺失 → 回退词法并标 degradedReasons=["vector"]。
 * 质量属性：FR-02、FR-20、PERF-03、REL-04/05、SEC-05。
 */
import type { AnicWikiConfig } from "../config";
import type { LexicalIndex, VectorLane } from "../contracts/ports";
import type { SearchItemDto, SearchResultDto } from "../shared/dto";
import { normalizeQuery, queryTerms } from "../core/tokenize";
import { makeSnippet } from "../core/snippet";
import { rrfFuse } from "../core/rrf";

export interface EvidenceSearchSources {
  index: LexicalIndex;
  vectorLane?: VectorLane;
  config: AnicWikiConfig;
}

export interface EvidenceSearchOptions {
  topK?: number;
  docId?: string;
  mode?: "auto" | "lexical" | "hybrid";
  /** 限定知识库范围；undefined 或空数组表示全部知识库（空数组在低层索引表示无结果）。 */
  kbIds?: string[];
}

interface RawChunk {
  docId: string;
  chunkId: number;
  headingPath: string;
  content: string;
  start: number;
}

function toDto(raw: RawChunk, terms: string[], score: number): SearchItemDto {
  const sn = makeSnippet(raw.content, terms);
  return {
    docId: raw.docId,
    chunkId: raw.chunkId,
    headingPath: raw.headingPath,
    snippet: sn.text,
    score,
    offsets: { start: raw.start + sn.relStart, end: raw.start + sn.relEnd },
  };
}

async function buildKbFilter(
  sources: EvidenceSearchSources,
  kbIds: string[] | undefined,
  hits: Array<{ docId: string }>,
): Promise<(docId: string) => boolean> {
  if (kbIds === undefined) return () => true;
  if (kbIds.length === 0) return () => false;
  const allowed = new Set(kbIds);
  const docKb = new Map<string, string>();
  for (const docId of new Set(hits.map((h) => h.docId))) {
    try {
      const doc = await sources.index.getDocument(docId);
      docKb.set(docId, doc?.kbId ?? "general");
    } catch {
      docKb.set(docId, "general");
    }
  }
  return (docId: string) => allowed.has(docKb.get(docId) ?? "general");
}

export async function searchEvidenceHybrid(
  sources: EvidenceSearchSources,
  query: string,
  options: EvidenceSearchOptions = {},
): Promise<{ dto: SearchResultDto; degraded: boolean }> {
  const topK = Math.max(1, Math.min(options.topK ?? 5, 10));
  const mode = options.mode ?? "auto";
  // 对外契约统一：空数组与 undefined 均表示全部知识库；低层索引仍保持“空数组=无结果”。
  const kbIds = options.kbIds !== undefined && options.kbIds.length > 0 ? options.kbIds : undefined;
  const nq = normalizeQuery(query);
  const terms = queryTerms(nq.normalized);
  const vectorRequested =
    mode === "hybrid" || (mode === "auto" && sources.config.evidence.vector.enabled);
  const lane = sources.vectorLane;
  const laneUsable = vectorRequested && lane !== undefined && lane.kind !== "none";
  const hybridLimit = Math.min(50, Math.max(topK + 1, topK * 2));
  const lexicalLimit = laneUsable ? hybridLimit : topK + 1;
  const hits =
    terms.length === 0
      ? []
      : await sources.index.search({
          query: nq.normalized,
          topK: lexicalLimit,
          ...(options.docId ? { docId: options.docId } : {}),
          ...(kbIds ? { kbIds } : {}),
        });

  let vectorHits: Array<{ docId: string; chunkId: number; score: number }> = [];
  let vectorFailed = false;
  if (vectorRequested) {
    if (!laneUsable) {
      const degradedReasons = ["vector"];
      const items = hits.slice(0, topK).map((h) => toDto(h, terms, h.score));
      return {
        dto: { items, truncated: hits.length > topK, degradedReasons },
        degraded: true,
      };
    }
  }
  if (vectorRequested && lane && laneUsable) {
    try {
      const raw = await lane.search(nq.normalized, hybridLimit);
      const kbAllowed = await buildKbFilter(sources, kbIds, raw);
      vectorHits = raw
        .filter(
          (h) =>
            h &&
            typeof h.docId === "string" &&
            Number.isFinite(h.chunkId) &&
            typeof h.score === "number" &&
            Number.isFinite(h.score),
        )
        .filter((h) => !options.docId || h.docId === options.docId)
        .filter((h) => kbAllowed(h.docId))
        .slice(0, hybridLimit);
    } catch {
      vectorHits = [];
      vectorFailed = true;
    }
  }

  const lexRaw = new Map<string, RawChunk>();
  const lexCandidates = hits.map((h) => {
    const id = `${h.docId}#${h.chunkId}`;
    lexRaw.set(id, {
      docId: h.docId,
      chunkId: h.chunkId,
      headingPath: h.headingPath,
      content: h.content,
      start: h.start,
    });
    return { id, score: h.score };
  });

  if (!laneUsable || vectorHits.length === 0) {
    const degradedReasons = vectorFailed ? ["vector"] : [];
    const items = hits.slice(0, topK).map((h) => toDto(h, terms, h.score));
    return {
      dto: { items, truncated: hits.length > topK, degradedReasons },
      degraded: degradedReasons.length > 0,
    };
  }

  const vecMap = new Map<string, number>();
  for (const v of vectorHits) {
    const id = `${v.docId}#${v.chunkId}`;
    vecMap.set(id, Math.max(vecMap.get(id) ?? Number.NEGATIVE_INFINITY, v.score));
  }
  const fused = rrfFuse([
    { name: "lexical", weight: 1, candidates: lexCandidates },
    {
      name: "vector",
      weight: 0.8,
      candidates: Array.from(vecMap, ([id, score]) => ({ id, score })),
    },
  ]).slice(0, topK);

  const items: SearchItemDto[] = [];
  for (const f of fused) {
    const hash = f.id.lastIndexOf("#");
    if (hash <= 0) continue;
    const docId = f.id.slice(0, hash);
    const chunkId = Number(f.id.slice(hash + 1));
    if (!Number.isFinite(chunkId)) continue;
    let raw = lexRaw.get(f.id);
    if (!raw) {
      try {
        const chunk = await sources.index.getChunk(docId, chunkId);
        if (!chunk) continue;
        raw = {
          docId,
          chunkId,
          headingPath: chunk.headingPath,
          content: chunk.content,
          start: chunk.start,
        };
      } catch {
        continue;
      }
    }
    items.push(toDto(raw, terms, f.score));
  }
  return {
    dto: {
      items,
      truncated: hits.length > topK || vectorHits.length >= hybridLimit,
      degradedReasons: [],
    },
    degraded: false,
  };
}
