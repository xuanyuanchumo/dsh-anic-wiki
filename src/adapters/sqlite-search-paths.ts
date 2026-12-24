/**
 * SQLite FTS5 词法检索的两条路径（从 sqlite-fts5-index 拆出以控制单文件规模）。
 * 职责：FTS5 MATCH（BM25 加权）与 LIKE 回退（流式 + 有界 top-K）的查询构造与行映射。
 * 边界：只构造/执行 SQL；不打开数据库、不做降级决策（由调用方决定何时回退）。
 * 失败模式：SQL 异常向上抛，由调用方决定是否回退。
 * 质量属性：UP-02、PERF-03、PERF-06。
 */
import type { SearchHit, SearchQuery } from "../contracts/ports";
import { likeScore, normalizeScore } from "../core/bm25";
import { escapeFts5Phrase, escapeLike } from "../core/tokenize";
import { normalizeDocumentSourceType } from "../shared/document-source";
import { num, str, type SqlDatabase } from "./sqlite-schema";

/** LIKE 回退的 top-K 上限（防止极端 topK 放大内存）。 */
const LIKE_TOP_K_LIMIT = 50;

/** 归一化 top-K：非有限/非正数一律 0（返回空），正数向下取整并封顶。 */
function normalizedTopK(raw: number, cap: number): number {
  if (!Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(Math.floor(raw), cap));
}

/** 命中排序：分数降序 → docId 升序 → ordinal 升序（与全量排序语义一致）。 */
export function compareHits(a: SearchHit, b: SearchHit): number {
  return (
    b.rawScore - a.rawScore ||
    (a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0) ||
    a.ordinal - b.ordinal
  );
}

/** FTS5 MATCH 查询：BM25(heading 权重 3, content 权重 1)，固定候选上限 100。 */
export function searchFts(db: SqlDatabase, terms: string[], query: SearchQuery): SearchHit[] {
  const topK = normalizedTopK(query.topK, 100);
  if (topK <= 0) return [];
  const match = terms.map(escapeFts5Phrase).join(" OR ");
  const clauses = ["chunks_fts MATCH ?"];
  const params: unknown[] = [match];
  if (query.docId) {
    clauses.push("c.doc_id = ?");
    params.push(query.docId);
  }
  if (query.kbIds !== undefined) {
    clauses.push(`d.kb_id IN (${query.kbIds.map(() => "?").join(", ")})`);
    params.push(...query.kbIds);
  }
  if (query.sourceTypes !== undefined) {
    clauses.push(`d.source_type IN (${query.sourceTypes.map(() => "?").join(", ")})`);
    params.push(...query.sourceTypes.map((t) => normalizeDocumentSourceType(t)));
  }
  const rows = db
    .prepare(
      `SELECT c.id AS row_id, c.doc_id AS doc_id, c.ordinal AS ordinal, c.heading_path AS heading_path,
              c.content AS content, c.start_offset AS start_offset, c.end_offset AS end_offset,
              -bm25(chunks_fts, 3.0, 1.0) AS m
       FROM chunks_fts
       JOIN chunks c ON c.id = chunks_fts.rowid
       JOIN documents d ON d.doc_id = c.doc_id
       WHERE ${clauses.join(" AND ")}
       ORDER BY m DESC, c.id ASC LIMIT 100`,
    )
    .all(...params);
  return rows.slice(0, topK).map((r) => {
    const raw = Math.max(0, num(r.m));
    return {
      docId: str(r.doc_id),
      chunkId: num(r.ordinal),
      ordinal: num(r.ordinal),
      headingPath: str(r.heading_path),
      content: str(r.content),
      start: num(r.start_offset),
      end: num(r.end_offset),
      score: normalizeScore(raw),
      rawScore: Math.round(raw * 1e6) / 1e6,
    };
  });
}

/**
 * LIKE 回退查询：无索引，不能简单加 LIMIT（会把排在后面的高分行截掉）。
 * 采用流式扫描 + 有界 top-K：内存只保留 K 条，同时保持与全量排序一致的顺序。
 */
export function searchLike(db: SqlDatabase, terms: string[], query: SearchQuery): SearchHit[] {
  const keep = normalizedTopK(query.topK, LIKE_TOP_K_LIMIT);
  if (keep <= 0) return [];
  const clauses = terms.map(
    () => "(c.heading_path LIKE ? ESCAPE '\\' OR c.content LIKE ? ESCAPE '\\')",
  );
  const filters: string[] = [];
  const params: unknown[] = [];
  if (query.docId) {
    filters.push("c.doc_id = ?");
    params.push(query.docId);
  }
  if (query.kbIds !== undefined) {
    filters.push(`d.kb_id IN (${query.kbIds.map(() => "?").join(", ")})`);
    params.push(...query.kbIds);
  }
  if (query.sourceTypes !== undefined) {
    filters.push(`d.source_type IN (${query.sourceTypes.map(() => "?").join(", ")})`);
    params.push(...query.sourceTypes.map((t) => normalizeDocumentSourceType(t)));
  }
  for (const t of terms) {
    const pattern = `%${escapeLike(t)}%`;
    params.push(pattern, pattern);
  }
  const stmt = db.prepare(
    `SELECT c.doc_id AS doc_id, c.ordinal AS ordinal, c.heading_path AS heading_path,
            c.content AS content, c.start_offset AS start_offset, c.end_offset AS end_offset
     FROM chunks c JOIN documents d ON d.doc_id = c.doc_id
     WHERE 1=1 ${filters.map((f) => `AND ${f}`).join(" ")} AND (${clauses.join(" OR ")})`,
  );
  const lowered = terms.map((t) => t.toLowerCase());
  const top: SearchHit[] = [];
  const consider = (row: Record<string, unknown>): void => {
    const heading = str(row.heading_path);
    const content = str(row.content);
    const raw = likeScore(heading.toLowerCase(), content.toLowerCase(), lowered);
    const hit: SearchHit = {
      docId: str(row.doc_id),
      chunkId: num(row.ordinal),
      ordinal: num(row.ordinal),
      headingPath: heading,
      content,
      start: num(row.start_offset),
      end: num(row.end_offset),
      score: normalizeScore(raw),
      rawScore: Math.round(raw * 1e6) / 1e6,
    };
    if (top.length < keep) {
      top.push(hit);
      return;
    }
    // 维护"当前最差项"：仅当严格优于它才替换，保证同分不驱逐先到者。
    let worst = 0;
    for (let i = 1; i < top.length; i += 1) {
      if (compareHits(top[i]!, top[worst]!) > 0) worst = i;
    }
    if (compareHits(hit, top[worst]!) < 0) top[worst] = hit;
  };
  if (typeof stmt.iterate === "function") {
    for (const row of stmt.iterate(...params)) consider(row);
  } else {
    // 驱动无 iterate 时退化为一次性读取；仍只保留 top-K，不额外持有全部已评分行。
    for (const row of stmt.all(...params)) consider(row);
  }
  // 最终统一排序：top-K 只保证集合正确，顺序必须在此确定（含少于 K 条的情形）。
  return top.sort(compareHits);
}
