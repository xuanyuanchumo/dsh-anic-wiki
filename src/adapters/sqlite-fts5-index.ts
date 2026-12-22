/**
 * SQLite FTS5（external-content + trigram）主词法索引（数学模型 §5.2/5.3）：整文档替换/删除、BM25 与 LIKE 回退；仅 open() 加载 node:sqlite，失败由调用方降级。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import type {
  DocumentInput,
  LexicalIndex,
  SearchHit,
  SearchQuery,
  StoredChunk,
  StoredDocument,
} from "../contracts/ports";
import { likeScore, normalizeScore } from "../core/bm25";
import { canonicalJson, sha256Hex } from "../core/hash";
import {
  escapeFts5Phrase,
  escapeLike,
  normalizeQuery,
  queryTerms,
  shouldUseFts5,
} from "../core/tokenize";
import { documentKnowledgeBaseId } from "../shared/knowledge-bases";
import { normalizeDocumentSourceType, sanitizeSourceMeta } from "../shared/document-source";
import type { DocumentSourceMeta } from "../contracts/ports";
import { EVIDENCE_SCHEMA_SQL as SCHEMA, num, str, type SqlDatabase } from "./sqlite-schema";

/** 当前 evidence 库结构版本：2 起 documents 增加 kb_id；3 起增加 source_type/source_meta（旧库 open() 时幂等 ALTER）。 */
export const EVIDENCE_SCHEMA_VERSION = 3;

/** 统一 source_meta 的哈希输入表示：解析旧行后按 sanitize + canonicalJson 归一，跨后端与键序一致。 */
function canonicalSourceMeta(raw: unknown): string {
  if (typeof raw !== "string" || raw.length === 0) return canonicalJson({});
  try {
    return canonicalJson(sanitizeSourceMeta(JSON.parse(raw) as unknown));
  } catch {
    return canonicalJson({});
  }
}

export class SqliteFts5Index implements LexicalIndex {
  readonly kind = "sqlite-fts5" as const;
  private db: SqlDatabase | null = null;

  constructor(readonly filePath: string) {}

  private requireDb(): SqlDatabase {
    if (!this.db) throw new Error("sqlite index not open");
    return this.db;
  }

  async open(): Promise<void> {
    if (this.db) return;
    if (this.filePath !== ":memory:")
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const mod = (await import("node:sqlite")) as unknown as {
      DatabaseSync: new (location: string) => SqlDatabase;
    };
    const db = new mod.DatabaseSync(this.filePath);
    try {
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec(SCHEMA);
      this.migrate(db);
      this.db = db;
    } catch (err) {
      db.close();
      throw err;
    }
  }

  /** 幂等迁移：v1 → v2 增加 kb_id；v2 → v3 增加 source_type/source_meta，并写入 user_version。 */
  private migrate(db: SqlDatabase): void {
    const columns = db
      .prepare("PRAGMA table_info(documents)")
      .all()
      .map((row) => str(row.name));
    if (!columns.includes("kb_id")) {
      db.exec("ALTER TABLE documents ADD COLUMN kb_id TEXT NOT NULL DEFAULT 'general';");
    }
    if (!columns.includes("source_type")) {
      db.exec("ALTER TABLE documents ADD COLUMN source_type TEXT NOT NULL DEFAULT 'file';");
    }
    if (!columns.includes("source_meta")) {
      db.exec("ALTER TABLE documents ADD COLUMN source_meta TEXT NOT NULL DEFAULT '{}';");
    }
    db.exec(`PRAGMA user_version = ${EVIDENCE_SCHEMA_VERSION};`);
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  async replaceDocument(doc: DocumentInput, importedAt: string): Promise<void> {
    const db = this.requireDb();
    db.exec("BEGIN IMMEDIATE;");
    try {
      db.prepare("DELETE FROM chunks WHERE doc_id = ?").run(doc.docId);
      db.prepare("DELETE FROM documents WHERE doc_id = ?").run(doc.docId);
      db.prepare(
        "INSERT INTO documents(doc_id, source_name, source_path, sha256, byte_size, chunk_count, imported_at, kb_id, source_type, source_meta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        doc.docId,
        doc.sourceName,
        doc.sourcePath,
        doc.sha256,
        doc.byteSize,
        doc.chunks.length,
        importedAt,
        documentKnowledgeBaseId(doc),
        normalizeDocumentSourceType(doc.sourceType),
        canonicalJson(sanitizeSourceMeta(doc.sourceMeta)),
      );
      const insert = db.prepare(
        "INSERT INTO chunks(doc_id, ordinal, heading_path, content, content_hash, start_offset, end_offset) VALUES (?, ?, ?, ?, ?, ?, ?)",
      );
      for (const ch of doc.chunks) {
        insert.run(
          doc.docId,
          ch.ordinal,
          ch.headingPath,
          ch.content,
          ch.contentHash,
          ch.start,
          ch.end,
        );
      }
      db.exec("COMMIT;");
    } catch (err) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // rollback failure leaves original error as primary
      }
      throw err;
    }
  }

  async hasDocument(docId: string): Promise<boolean> {
    const row = this.requireDb()
      .prepare("SELECT 1 AS ok FROM documents WHERE doc_id = ?")
      .get(docId);
    return row !== undefined;
  }

  private mapDocument(row: Record<string, unknown>): StoredDocument {
    let meta: DocumentSourceMeta = {};
    const rawMeta = str(row.source_meta);
    if (rawMeta) {
      try {
        meta = sanitizeSourceMeta(JSON.parse(rawMeta) as unknown);
      } catch {
        meta = {};
      }
    }
    return {
      docId: str(row.doc_id),
      sourceName: str(row.source_name),
      sourcePath: str(row.source_path),
      sha256: str(row.sha256),
      byteSize: num(row.byte_size),
      chunkCount: num(row.chunk_count),
      importedAt: str(row.imported_at),
      kbId: str(row.kb_id) || "general",
      sourceType: normalizeDocumentSourceType(row.source_type),
      sourceMeta: meta,
    };
  }

  async getDocument(docId: string): Promise<StoredDocument | undefined> {
    const row = this.requireDb().prepare("SELECT * FROM documents WHERE doc_id = ?").get(docId);
    return row ? this.mapDocument(row) : undefined;
  }

  async listDocuments(): Promise<StoredDocument[]> {
    const rows = this.requireDb().prepare("SELECT * FROM documents ORDER BY doc_id ASC").all();
    return rows.map((row) => this.mapDocument(row));
  }

  /** 删除文档与片段（知识包停用时撤销索引）；单事务保证一致。 */
  async deleteDocument(docId: string): Promise<boolean> {
    const db = this.requireDb();
    db.exec("BEGIN IMMEDIATE;");
    try {
      db.prepare("DELETE FROM chunks WHERE doc_id = ?").run(docId);
      const res = db.prepare("DELETE FROM documents WHERE doc_id = ?").run(docId);
      db.exec("COMMIT;");
      return Number((res as { changes?: number | bigint }).changes ?? 0) > 0;
    } catch (err) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // rollback failure leaves original error as primary
      }
      throw err;
    }
  }

  async getChunk(docId: string, chunkId: number): Promise<StoredChunk | undefined> {
    const row = this.requireDb()
      .prepare("SELECT * FROM chunks WHERE doc_id = ? AND ordinal = ?")
      .get(docId, chunkId);
    return row ? this.toChunk(row) : undefined;
  }

  async listChunks(docId: string): Promise<StoredChunk[]> {
    const rows = this.requireDb()
      .prepare("SELECT * FROM chunks WHERE doc_id = ? ORDER BY ordinal ASC")
      .all(docId);
    return rows.map((row) => this.toChunk(row));
  }

  private toChunk(row: Record<string, unknown>): StoredChunk {
    return {
      docId: str(row.doc_id),
      chunkId: num(row.ordinal),
      ordinal: num(row.ordinal),
      headingPath: str(row.heading_path),
      content: str(row.content),
      contentHash: str(row.content_hash),
      start: num(row.start_offset),
      end: num(row.end_offset),
    };
  }

  async search(query: SearchQuery): Promise<SearchHit[]> {
    const db = this.requireDb();
    const nq = normalizeQuery(query.query);
    const terms = queryTerms(nq.normalized);
    if (terms.length === 0) return [];
    if (query.kbIds !== undefined && query.kbIds.length === 0) return [];
    if (query.sourceTypes !== undefined && query.sourceTypes.length === 0) return [];
    if (shouldUseFts5(nq.codePointLen)) {
      try {
        const hits = this.searchFts(db, terms, query);
        if (hits.length > 0) return hits;
      } catch {
        // FTS5 MATCH 语法/扩展异常：回退 LIKE，不向调用方抛出
      }
    }
    return this.searchLike(db, terms, query);
  }

  private searchFts(db: SqlDatabase, terms: string[], query: SearchQuery): SearchHit[] {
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
    return rows.slice(0, query.topK).map((r) => {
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

  private searchLike(db: SqlDatabase, terms: string[], query: SearchQuery): SearchHit[] {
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
    const rows = db
      .prepare(
        `SELECT c.doc_id AS doc_id, c.ordinal AS ordinal, c.heading_path AS heading_path,
                c.content AS content, c.start_offset AS start_offset, c.end_offset AS end_offset
         FROM chunks c JOIN documents d ON d.doc_id = c.doc_id
         WHERE 1=1 ${filters.map((f) => `AND ${f}`).join(" ")} AND (${clauses.join(" OR ")})`,
      )
      .all(...params);
    const lowered = terms.map((t) => t.toLowerCase());
    const hits: SearchHit[] = rows.map((r) => {
      const heading = str(r.heading_path);
      const content = str(r.content);
      const raw = likeScore(heading.toLowerCase(), content.toLowerCase(), lowered);
      return {
        docId: str(r.doc_id),
        chunkId: num(r.ordinal),
        ordinal: num(r.ordinal),
        headingPath: heading,
        content,
        start: num(r.start_offset),
        end: num(r.end_offset),
        score: normalizeScore(raw),
        rawScore: Math.round(raw * 1e6) / 1e6,
      };
    });
    return hits
      .sort(
        (a, b) =>
          b.rawScore - a.rawScore ||
          (a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0) ||
          a.ordinal - b.ordinal,
      )
      .slice(0, query.topK);
  }

  async documentCount(): Promise<number> {
    const row = this.requireDb().prepare("SELECT COUNT(*) AS n FROM documents").get();
    return num(row?.n);
  }

  async chunkCount(): Promise<number> {
    const row = this.requireDb().prepare("SELECT COUNT(*) AS n FROM chunks").get();
    return num(row?.n);
  }

  async indexHash(): Promise<string> {
    const rows = this.requireDb()
      .prepare(
        "SELECT d.doc_id AS doc_id, d.kb_id AS kb_id, d.source_type AS source_type, d.source_meta AS source_meta, c.ordinal AS ordinal, c.content_hash AS content_hash FROM documents d LEFT JOIN chunks c ON c.doc_id = d.doc_id ORDER BY d.doc_id ASC, c.ordinal ASC",
      )
      .all();
    const docs = new Map<string, [string, string, string, string, unknown[]]>();
    for (const r of rows) {
      const docId = str(r.doc_id);
      let parts = docs.get(docId);
      if (!parts) {
        parts = [
          docId,
          str(r.kb_id) || "general",
          normalizeDocumentSourceType(r.source_type),
          canonicalSourceMeta(r.source_meta),
          [],
        ];
        docs.set(docId, parts);
      }
      if (r.ordinal !== null && r.ordinal !== undefined) {
        parts[4].push([num(r.ordinal), str(r.content_hash)]);
      }
    }
    return sha256Hex(canonicalJson(Array.from(docs.values())));
  }

  async clear(): Promise<void> {
    const db = this.requireDb();
    db.exec("BEGIN IMMEDIATE;");
    try {
      db.exec("DELETE FROM chunks; DELETE FROM documents;");
      db.exec("COMMIT;");
    } catch (err) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // preserve original error
      }
      throw err;
    }
  }
}
