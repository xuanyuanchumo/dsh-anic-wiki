/**
 * 内存倒排词法索引（降级路径，数学模型 §5.4）。
 * 职责：与 SQLite 适配器同契约；CJK bigram / ASCII 词倒排 + BM25F 归一化分。
 * 边界：不访问文件系统；所有数据在进程内；确定性排序。
 * 失败模式：空库/未命中返回 []；不抛错。
 * 质量属性：UP-02、COMPAT-02、REL-05。
 */
import type {
  DocumentInput,
  LexicalIndex,
  SearchHit,
  SearchQuery,
  StoredChunk,
  StoredDocument,
} from "../contracts/ports";
import {
  bm25fScore,
  countOccurrences,
  likeScore,
  LIKE_FALLBACK_TOP_K_LIMIT,
  normalizeScore,
  normalizeSearchTopK,
  SEARCH_TOP_K_LIMIT,
} from "../core/bm25";
import { canonicalJson, sha256Hex } from "../core/hash";
import { indexKeys, normalizeQuery, queryTerms, shouldUseFts5 } from "../core/tokenize";
import { documentKnowledgeBaseId } from "../shared/knowledge-bases";
import { normalizeDocumentSourceType, sanitizeSourceMeta } from "../shared/document-source";

export class MemoryLexicalIndex implements LexicalIndex {
  readonly kind = "memory" as const;
  private docs = new Map<string, StoredDocument>();
  private chunks = new Map<number, StoredChunk>();
  private rowLength = new Map<number, number>();
  private docChunkIds = new Map<string, number[]>();
  /** posting 值编码为 tfH * 64 + tfC（两者上限 63，占 6 位），减少 10k 级语料的堆对象开销。 */
  private postings = new Map<string, Map<number, number>>();
  private nextRowId = 1;
  private totalChunkLength = 0;

  async open(): Promise<void> {}

  close(): void {}

  async replaceDocument(doc: DocumentInput, importedAt: string): Promise<void> {
    await this.deleteDocument(doc.docId);
    const ids: number[] = [];
    for (const ch of doc.chunks) {
      const rowId = this.nextRowId;
      this.nextRowId += 1;
      const stored: StoredChunk = { ...ch, docId: doc.docId, chunkId: ch.ordinal };
      this.chunks.set(rowId, stored);
      ids.push(rowId);
      const length = ch.content.length + ch.headingPath.length;
      this.totalChunkLength += length;
      this.rowLength.set(rowId, length);
      const lowerH = ch.headingPath.toLowerCase();
      const lowerC = ch.content.toLowerCase();
      const keys = new Set<string>();
      for (const part of `${lowerH} ${lowerC}`.split(/[^\p{L}\p{N}_]+/u)) {
        if (!part) continue;
        for (const k of indexKeys(part)) keys.add(k);
      }
      for (const key of keys) {
        const map = this.postings.get(key) ?? new Map<number, number>();
        const tfH = Math.min(63, countOccurrences(lowerH, key));
        const tfC = Math.min(63, countOccurrences(lowerC, key));
        map.set(rowId, tfH * 64 + tfC);
        this.postings.set(key, map);
      }
    }
    this.docChunkIds.set(doc.docId, ids);
    this.docs.set(doc.docId, {
      docId: doc.docId,
      sourceName: doc.sourceName,
      sourcePath: doc.sourcePath,
      sha256: doc.sha256,
      byteSize: doc.byteSize,
      chunkCount: doc.chunks.length,
      importedAt,
      kbId: documentKnowledgeBaseId(doc),
      sourceType: normalizeDocumentSourceType(doc.sourceType),
      sourceMeta: sanitizeSourceMeta(doc.sourceMeta),
    });
  }

  private matchesScope(docId: string, kbIds: string[] | undefined): boolean {
    if (kbIds === undefined) return true;
    if (kbIds.length === 0) return false;
    const kb = this.docs.get(docId)?.kbId ?? "general";
    return kbIds.includes(kb);
  }

  private matchesSourceTypes(docId: string, sourceTypes: string[] | undefined): boolean {
    if (sourceTypes === undefined) return true;
    if (sourceTypes.length === 0) return false;
    const type = this.docs.get(docId)?.sourceType ?? "file";
    return sourceTypes.includes(type);
  }

  async deleteDocument(docId: string): Promise<boolean> {
    const ids = this.docChunkIds.get(docId);
    const existed = ids !== undefined || this.docs.has(docId);
    if (!ids) {
      this.docs.delete(docId);
      return existed;
    }
    for (const rowId of ids) {
      const ch = this.chunks.get(rowId);
      if (ch) this.totalChunkLength -= ch.content.length + ch.headingPath.length;
      this.chunks.delete(rowId);
      this.rowLength.delete(rowId);
      for (const [key, map] of this.postings) {
        map.delete(rowId);
        if (map.size === 0) this.postings.delete(key);
      }
    }
    this.docChunkIds.delete(docId);
    this.docs.delete(docId);
    return existed;
  }

  async hasDocument(docId: string): Promise<boolean> {
    return this.docs.has(docId);
  }

  async getDocument(docId: string): Promise<StoredDocument | undefined> {
    return this.docs.get(docId);
  }

  async listDocuments(): Promise<StoredDocument[]> {
    return Array.from(this.docs.values()).sort((a, b) =>
      a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0,
    );
  }

  private rowOf(docId: string, chunkId: number): { rowId: number; chunk: StoredChunk } | undefined {
    const ids = this.docChunkIds.get(docId) ?? [];
    for (const rowId of ids) {
      const ch = this.chunks.get(rowId);
      if (ch && ch.ordinal === chunkId) return { rowId, chunk: ch };
    }
    return undefined;
  }

  async getChunk(docId: string, chunkId: number): Promise<StoredChunk | undefined> {
    return this.rowOf(docId, chunkId)?.chunk;
  }

  async listChunks(docId: string): Promise<StoredChunk[]> {
    const ids = this.docChunkIds.get(docId) ?? [];
    return ids
      .map((rowId) => this.chunks.get(rowId))
      .filter((c): c is StoredChunk => c !== undefined)
      .sort((a, b) => a.ordinal - b.ordinal);
  }

  async search(query: SearchQuery): Promise<SearchHit[]> {
    const nq = normalizeQuery(query.query);
    const terms = queryTerms(nq.normalized);
    if (terms.length === 0 || this.chunks.size === 0) return [];
    if (query.sourceTypes !== undefined && query.sourceTypes.length === 0) return [];
    if (!shouldUseFts5(nq.codePointLen)) return this.searchLikeFallback(terms, query);
    const termData = terms.map((term) => {
      const keys = indexKeys(term);
      const maps = keys.map((key) => this.postings.get(key));
      let docFreq = 0;
      for (const map of maps) docFreq = Math.max(docFreq, map?.size ?? 0);
      return { term, keys, maps, docFreq: Math.max(1, docFreq) };
    });
    const candidateRows = new Set<number>();
    for (const td of termData) {
      if (td.keys.length === 0) continue;
      let termRows: Set<number> | null = null;
      const [first, ...rest] = td.maps;
      if (!first) continue;
      termRows = new Set(first.keys());
      for (const rows of rest) {
        if (!rows) {
          termRows.clear();
          break;
        }
        for (const id of termRows) if (!rows.has(id)) termRows.delete(id);
        if (termRows.size === 0) break;
      }
      for (const id of termRows) candidateRows.add(id);
    }
    const n = this.chunks.size;
    const avgLen = this.totalChunkLength / Math.max(1, n);
    const topK = normalizeSearchTopK(query.topK, SEARCH_TOP_K_LIMIT);
    if (topK === 0) return [];
    const top: SearchHit[] = [];
    const betterThanWorst = (raw: number, docId: string, ordinal: number): boolean => {
      if (top.length < topK) return true;
      const worst = top[top.length - 1];
      if (!worst) return true;
      if (raw !== worst.rawScore) return raw > worst.rawScore;
      if (docId !== worst.docId) return docId < worst.docId;
      return ordinal < worst.ordinal;
    };
    for (const rowId of candidateRows) {
      const ch = this.chunks.get(rowId);
      const length = this.rowLength.get(rowId);
      if (!ch || length === undefined) continue;
      if (query.docId && ch.docId !== query.docId) continue;
      if (!this.matchesScope(ch.docId, query.kbIds)) continue;
      if (!this.matchesSourceTypes(ch.docId, query.sourceTypes)) continue;
      let scoreRaw = 0;
      for (const td of termData) {
        let tfH = 64;
        let tfC = 64;
        let missing = false;
        for (const map of td.maps) {
          const code = map?.get(rowId);
          if (code === undefined) {
            missing = true;
            break;
          }
          tfH = Math.min(tfH, code >> 6);
          tfC = Math.min(tfC, code & 63);
        }
        if (missing || (tfH === 0 && tfC === 0)) continue;
        scoreRaw += bm25fScore({
          tfHeading: tfH,
          tfContent: tfC,
          length,
          avgLength: avgLen,
          docCount: n,
          docFreq: td.docFreq,
        });
      }
      if (scoreRaw <= 0) continue;
      const rounded = Math.round(scoreRaw * 1e6) / 1e6;
      if (!betterThanWorst(rounded, ch.docId, ch.ordinal)) continue;
      const hit: SearchHit = {
        docId: ch.docId,
        chunkId: ch.ordinal,
        ordinal: ch.ordinal,
        headingPath: ch.headingPath,
        content: ch.content,
        start: ch.start,
        end: ch.end,
        score: normalizeScore(scoreRaw),
        rawScore: rounded,
      };
      let pos = 0;
      while (pos < top.length) {
        const cur = top[pos]!;
        if (
          hit.rawScore > cur.rawScore ||
          (hit.rawScore === cur.rawScore &&
            (hit.docId < cur.docId || (hit.docId === cur.docId && hit.ordinal < cur.ordinal)))
        ) {
          break;
        }
        pos += 1;
      }
      top.splice(pos, 0, hit);
      if (top.length > topK) top.pop();
    }
    if (top.length === 0) return this.searchLikeFallback(terms, query);
    return top;
  }

  /** LIKE 回退路径（短查询或倒排主路径 0 结果）：与 SQLite 回退同公式、同排序。 */
  private searchLikeFallback(terms: string[], query: SearchQuery): SearchHit[] {
    const topK = normalizeSearchTopK(query.topK, LIKE_FALLBACK_TOP_K_LIMIT);
    if (topK === 0) return [];
    const lowered = terms.map((t) => t.toLowerCase());
    const hits: SearchHit[] = [];
    for (const ch of this.chunks.values()) {
      if (query.docId && ch.docId !== query.docId) continue;
      if (!this.matchesScope(ch.docId, query.kbIds)) continue;
      if (!this.matchesSourceTypes(ch.docId, query.sourceTypes)) continue;
      const raw = likeScore(ch.headingPath.toLowerCase(), ch.content.toLowerCase(), lowered);
      if (raw <= 0) continue;
      hits.push({
        docId: ch.docId,
        chunkId: ch.ordinal,
        ordinal: ch.ordinal,
        headingPath: ch.headingPath,
        content: ch.content,
        start: ch.start,
        end: ch.end,
        score: normalizeScore(raw),
        rawScore: Math.round(raw * 1e6) / 1e6,
      });
    }
    return hits
      .sort(
        (a, b) =>
          b.rawScore - a.rawScore ||
          (a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0) ||
          a.ordinal - b.ordinal,
      )
      .slice(0, topK);
  }

  async documentCount(): Promise<number> {
    return this.docs.size;
  }

  async chunkCount(): Promise<number> {
    return this.chunks.size;
  }

  async indexHash(): Promise<string> {
    const docs = await this.listDocuments();
    const parts: unknown[] = [];
    for (const d of docs) {
      const chunks = await this.listChunks(d.docId);
      parts.push([
        d.docId,
        d.kbId ?? "general",
        d.sourceType ?? "file",
        canonicalJson(d.sourceMeta ?? {}),
        chunks.map((c) => [c.ordinal, c.contentHash]),
      ]);
    }
    return sha256Hex(canonicalJson(parts));
  }

  async clear(): Promise<void> {
    this.docs.clear();
    this.chunks.clear();
    this.rowLength.clear();
    this.docChunkIds.clear();
    this.postings.clear();
    this.totalChunkLength = 0;
    this.nextRowId = 1;
  }
}
