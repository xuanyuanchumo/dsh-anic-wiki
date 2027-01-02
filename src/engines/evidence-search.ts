/**
 * 证据检索（词法 + 可选向量 lane 混合）：供 recall、awiki_search、memory_search 共用。
 * 职责：词法 TopK+1 截断标记；hybrid/auto 时调用注入的 VectorLane 并以 RRF(k=60) 融合；不可用/异常显式降级 vector。
 * 边界：只读索引；不访问宿主；不改变无向量时的词法排序与分数；向量调用异常隔离为降级。
 * 失败模式：向量 lane 抛错或缺失 → 回退词法并标 degradedReasons=["vector"]。
 * 质量属性：FR-02、FR-20、PERF-03、REL-04/05、SEC-05。
 */
import type { AnicWikiConfig } from "../config";
import type { DocumentSourceType, LexicalIndex, VectorLane } from "../contracts/ports";
import { normalizeDocumentSourceType } from "../shared/document-source";
import { documentKnowledgeBaseId } from "../shared/knowledge-bases";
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
  /** 结果偏移（0 起始）；用于 UI 检索分页，默认 0 时保持既有 TopK 行为。 */
  offset?: number;
  docId?: string;
  mode?: "auto" | "lexical" | "hybrid";
  /** 限定知识库范围；undefined 或空数组表示全部知识库（空数组在低层索引表示无结果）。 */
  kbIds?: string[];
  /** 限定来源类型；undefined 或空数组表示全部来源。 */
  sourceTypes?: DocumentSourceType[];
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

async function buildVectorFilter(
  sources: EvidenceSearchSources,
  filters: { kbIds?: string[]; sourceTypes?: DocumentSourceType[] },
  hits: Array<{ docId: string }>,
): Promise<(docId: string) => boolean> {
  const hasKb = filters.kbIds !== undefined;
  const hasType = filters.sourceTypes !== undefined;
  if (!hasKb && !hasType) return () => true;
  if (hasKb && filters.kbIds?.length === 0) return () => false;
  if (hasType && filters.sourceTypes?.length === 0) return () => false;
  const allowedKb = hasKb ? new Set(filters.kbIds) : undefined;
  const allowedType = hasType ? new Set(filters.sourceTypes) : undefined;
  const meta = new Map<string, { kbId: string; sourceType: DocumentSourceType }>();
  for (const docId of new Set(hits.map((h) => h.docId))) {
    try {
      const doc = await sources.index.getDocument(docId);
      // fail-closed：过滤条件开启时，无法证明归属的向量候选一律排除，
      // 不回退到 general/file 猜测（否则元数据损坏会越过知识库/来源过滤）。
      if (!doc) continue;
      meta.set(docId, {
        kbId: documentKnowledgeBaseId(doc),
        sourceType: normalizeDocumentSourceType(doc.sourceType),
      });
    } catch {
      // 元数据读取失败视为不可证明归属：不写入 meta，由过滤函数排除。
    }
  }
  return (docId: string) => {
    const m = meta.get(docId);
    if (!m) return false;
    if (allowedKb && !allowedKb.has(m.kbId)) return false;
    if (allowedType && !allowedType.has(m.sourceType)) return false;
    return true;
  };
}

async function enrichSourceMeta(
  sources: EvidenceSearchSources,
  items: SearchItemDto[],
): Promise<SearchItemDto[]> {
  if (items.length === 0) return items;
  const meta = new Map<
    string,
    {
      kbId: string;
      sourceType: DocumentSourceType;
      sourceMeta?: NonNullable<SearchItemDto["sourceMeta"]>;
    }
  >();
  for (const docId of new Set(items.map((i) => i.docId))) {
    try {
      const doc = await sources.index.getDocument(docId);
      if (doc) {
        const sourceMeta = doc.sourceMeta as NonNullable<SearchItemDto["sourceMeta"]> | undefined;
        meta.set(docId, {
          kbId: documentKnowledgeBaseId(doc),
          sourceType: normalizeDocumentSourceType(doc.sourceType),
          ...(sourceMeta && Object.keys(sourceMeta).length > 0 ? { sourceMeta } : {}),
        });
      }
    } catch {
      // 来源元数据仅是增强信息，读取失败不阻断检索结果
    }
  }
  return items.map((item) => {
    const m = meta.get(item.docId);
    if (!m) return item;
    const enriched: SearchItemDto = { ...item, sourceType: m.sourceType, kbId: m.kbId };
    if (m.sourceMeta) enriched.sourceMeta = m.sourceMeta;
    return enriched;
  });
}

export async function searchEvidenceHybrid(
  sources: EvidenceSearchSources,
  query: string,
  options: EvidenceSearchOptions = {},
): Promise<{ dto: SearchResultDto; degraded: boolean }> {
  const topK = Math.max(1, Math.min(options.topK ?? 5, 10));
  const offset = Math.max(
    0,
    typeof options.offset === "number" && Number.isFinite(options.offset)
      ? Math.floor(options.offset)
      : 0,
  );
  const mode = options.mode ?? "auto";
  // 对外契约统一：空数组与 undefined 均表示全部知识库；低层索引仍保持“空数组=无结果”。
  const kbIds = options.kbIds !== undefined && options.kbIds.length > 0 ? options.kbIds : undefined;
  const sourceTypes =
    options.sourceTypes !== undefined && options.sourceTypes.length > 0
      ? options.sourceTypes
      : undefined;
  const nq = normalizeQuery(query);
  const terms = queryTerms(nq.normalized);
  const vectorRequested =
    mode === "hybrid" || (mode === "auto" && sources.config.evidence.vector.enabled);
  const lane = sources.vectorLane;
  const laneUsable = vectorRequested && lane !== undefined && lane.kind !== "none";
  const windowBase = offset + topK;
  // 索引层最多返回 100 条（SEARCH_TOP_K_LIMIT）：分页窗口按 offset+topK 扩张并保留 +1 截断探针。
  const hybridLimit = Math.min(100, Math.max(windowBase + 1, windowBase * 2));
  const lexicalLimit = laneUsable ? hybridLimit : Math.min(100, windowBase + 1);
  const hits =
    terms.length === 0
      ? []
      : await sources.index.search({
          query: nq.normalized,
          topK: lexicalLimit,
          ...(options.docId ? { docId: options.docId } : {}),
          ...(kbIds ? { kbIds } : {}),
          ...(sourceTypes ? { sourceTypes } : {}),
        });

  let vectorHits: Array<{ docId: string; chunkId: number; score: number }> = [];
  let vectorFailed = false;
  if (vectorRequested) {
    if (!laneUsable) {
      const degradedReasons = ["vector"];
      const items = await enrichSourceMeta(
        sources,
        hits.slice(offset, offset + topK).map((h) => toDto(h, terms, h.score)),
      );
      return {
        dto: { items, truncated: hits.length > offset + topK, degradedReasons },
        degraded: true,
      };
    }
  }
  // 词项为空（纯标点/空白）时不调用向量 lane，避免用无意义查询拉回不相关向量命中。
  if (vectorRequested && lane && laneUsable && terms.length > 0) {
    try {
      const rawUnknown: unknown = await lane.search(nq.normalized, hybridLimit);
      if (!Array.isArray(rawUnknown)) throw new Error("invalid vector lane response");
      // 先做条目级结构校验，避免单个畸形命中把整条向量 lane 判成故障。
      const raw = rawUnknown.filter(
        (h): h is { docId: string; chunkId: number; score: number } =>
          typeof h === "object" &&
          h !== null &&
          typeof (h as { docId?: unknown }).docId === "string" &&
          (h as { docId: string }).docId.length > 0 &&
          typeof (h as { chunkId?: unknown }).chunkId === "number" &&
          Number.isInteger((h as { chunkId: number }).chunkId) &&
          (h as { chunkId: number }).chunkId >= 0 &&
          typeof (h as { score?: unknown }).score === "number" &&
          Number.isFinite((h as { score: number }).score),
      );
      const allowed = await buildVectorFilter(
        sources,
        {
          ...(kbIds ? { kbIds } : {}),
          ...(sourceTypes ? { sourceTypes } : {}),
        },
        raw,
      );
      vectorHits = raw
        .filter((h) => !options.docId || h.docId === options.docId)
        .filter((h) => allowed(h.docId))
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
    const items = await enrichSourceMeta(
      sources,
      hits.slice(offset, offset + topK).map((h) => toDto(h, terms, h.score)),
    );
    return {
      dto: { items, truncated: hits.length > offset + topK, degradedReasons },
      degraded: degradedReasons.length > 0,
    };
  }

  const vecMap = new Map<string, number>();
  for (const v of vectorHits) {
    const id = `${v.docId}#${v.chunkId}`;
    vecMap.set(id, Math.max(vecMap.get(id) ?? Number.NEGATIVE_INFINITY, v.score));
  }
  const fusedAll = rrfFuse([
    { name: "lexical", weight: 1, candidates: lexCandidates },
    {
      name: "vector",
      weight: 0.8,
      candidates: Array.from(vecMap, ([id, score]) => ({ id, score })),
    },
  ]);
  const fused = fusedAll.slice(offset, offset + topK);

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
      items: await enrichSourceMeta(sources, items),
      truncated: fusedAll.length > offset + topK,
      degradedReasons: [],
    },
    degraded: false,
  };
}
