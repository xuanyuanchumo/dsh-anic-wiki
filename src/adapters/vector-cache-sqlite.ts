/**
 * 向量缓存 SQLite 适配器（derived/vectors.sqlite，永不进 git）。
 * 职责：按 (model_key, chunk_hash) 存取 Float32 向量、维度校验、容量裁剪、损坏备份重建。
 * 边界：不计算 embedding；仅本地持久化；不可用时调用方降级为仅内存缓存；不保存原文。
 * 失败模式：quick_check/打开失败时重命名损坏文件为 .corrupt-* 后重建；仍失败抛 AW_VECTOR_CACHE_CORRUPT。
 * 质量属性：FR-46、PERF-02、REL-05、SEC-03。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { DomainError } from "../contracts/errors";
import { VECTOR_CACHE_SCHEMA_VERSION } from "../contracts/constants";
import type { SqlDatabase, SqlStatement } from "./sqlite-schema";

export interface VectorCachePort {
  get(modelKey: string, chunkHash: string): Promise<number[] | undefined>;
  put(modelKey: string, chunkHash: string, vector: number[], updatedAt: string): Promise<void>;
  invalidateModel?(modelKey: string): Promise<void>;
}

export interface VectorCacheStats {
  entries: number;
  bytes: number;
  models: number;
}

const VECTOR_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS vector_cache (
  model_key TEXT NOT NULL,
  chunk_hash TEXT NOT NULL,
  dimensions INTEGER NOT NULL,
  vector BLOB NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (model_key, chunk_hash)
);
CREATE INDEX IF NOT EXISTS idx_vector_cache_updated ON vector_cache(updated_at);
`;

export const VECTOR_CACHE_DEFAULT_MAX_ENTRIES = 500_000;
export const VECTOR_CACHE_DEFAULT_MAX_BYTES = 200 * 1024 * 1024;

export function encodeVector(vector: readonly number[]): Uint8Array {
  const buf = Buffer.allocUnsafe(vector.length * 4);
  for (let i = 0; i < vector.length; i += 1) buf.writeFloatLE(vector[i]!, i * 4);
  return buf;
}

export function decodeVector(blob: unknown, dimensions: number): number[] | undefined {
  if (!(blob instanceof Uint8Array) || !Number.isInteger(dimensions) || dimensions <= 0)
    return undefined;
  if (blob.byteLength !== dimensions * 4) return undefined;
  const view = Buffer.from(blob.buffer, blob.byteOffset, blob.byteLength);
  const out = Array.from({ length: dimensions }, () => 0);
  for (let i = 0; i < dimensions; i += 1) {
    const value = view.readFloatLE(i * 4);
    if (!Number.isFinite(value)) return undefined;
    out[i] = value;
  }
  return out;
}

export class SqliteVectorCache implements VectorCachePort {
  readonly kind = "sqlite-vector-cache" as const;
  private db: SqlDatabase | null = null;
  private readonly maxEntries: number;
  private readonly maxBytes: number;

  constructor(
    readonly filePath: string,
    options: { maxEntries?: number; maxBytes?: number } = {},
  ) {
    this.maxEntries = options.maxEntries ?? VECTOR_CACHE_DEFAULT_MAX_ENTRIES;
    this.maxBytes = options.maxBytes ?? VECTOR_CACHE_DEFAULT_MAX_BYTES;
  }

  private requireDb(): SqlDatabase {
    if (!this.db)
      throw new DomainError("AW_VECTOR_CACHE_CORRUPT", "向量缓存未打开", "检查状态并重试");
    return this.db;
  }

  private async openRaw(): Promise<SqlDatabase> {
    if (this.filePath !== ":memory:")
      await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const mod = (await import("node:sqlite")) as unknown as {
      DatabaseSync: new (location: string) => SqlDatabase;
    };
    const db = new mod.DatabaseSync(this.filePath);
    try {
      const check = db.prepare("PRAGMA quick_check").get() as Record<string, unknown> | undefined;
      const rawCheck = check ? Object.values(check)[0] : "";
      const value = typeof rawCheck === "string" ? rawCheck : "";
      if (value.toLowerCase() !== "ok") throw new Error(`quick_check: ${value}`);
      const version = Number(
        (db.prepare("PRAGMA user_version").get() as Record<string, unknown> | undefined)
          ?.user_version ?? 0,
      );
      if (version > VECTOR_CACHE_SCHEMA_VERSION) {
        throw new DomainError(
          "AW_VECTOR_CACHE_CORRUPT",
          "向量缓存 schema 版本高于当前支持",
          "删除 derived/vectors.sqlite 后重建缓存",
        );
      }
      db.exec("PRAGMA journal_mode = WAL;");
      db.exec(VECTOR_SCHEMA_SQL);
      db.exec(`PRAGMA user_version = ${VECTOR_CACHE_SCHEMA_VERSION};`);
      return db;
    } catch (err) {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      throw err;
    }
  }

  async open(): Promise<void> {
    if (this.db) return;
    try {
      this.db = await this.openRaw();
    } catch (err) {
      if (err instanceof DomainError) throw err;
      if (this.filePath !== ":memory:") {
        const backup = `${this.filePath}.corrupt-${Date.now()}`;
        try {
          await fs.rename(this.filePath, backup);
        } catch {
          /* 原文件可能不存在 */
        }
        for (const suffix of ["-wal", "-shm"]) {
          await fs.rm(`${this.filePath}${suffix}`, { force: true }).catch(() => undefined);
        }
      }
      try {
        this.db = await this.openRaw();
      } catch (retryErr) {
        throw new DomainError(
          "AW_VECTOR_CACHE_CORRUPT",
          `向量缓存不可用：${retryErr instanceof Error ? retryErr.message : String(retryErr)}`,
          "删除 derived/vectors.sqlite 后重试；词法检索不受影响",
        );
      }
    }
  }

  close(): void {
    if (this.db) {
      this.db.close();
      this.db = null;
    }
  }

  async get(modelKey: string, chunkHash: string): Promise<number[] | undefined> {
    if (!this.db) return undefined;
    try {
      const row = this.requireDb()
        .prepare(
          "SELECT dimensions, vector FROM vector_cache WHERE model_key = ? AND chunk_hash = ?",
        )
        .get(modelKey, chunkHash);
      if (!row) return undefined;
      const dims =
        typeof row.dimensions === "bigint" ? Number(row.dimensions) : Number(row.dimensions);
      return decodeVector(row.vector, dims);
    } catch {
      return undefined;
    }
  }

  async put(
    modelKey: string,
    chunkHash: string,
    vector: number[],
    updatedAt: string,
  ): Promise<void> {
    if (!this.db) return;
    if (
      !Array.isArray(vector) ||
      vector.length === 0 ||
      vector.length > 8192 ||
      !vector.every((x) => typeof x === "number" && Number.isFinite(x))
    ) {
      return;
    }
    const stmt: SqlStatement = this.requireDb().prepare(
      `INSERT INTO vector_cache(model_key, chunk_hash, dimensions, vector, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(model_key, chunk_hash) DO UPDATE SET
         dimensions = excluded.dimensions, vector = excluded.vector, updated_at = excluded.updated_at`,
    );
    stmt.run(modelKey, chunkHash, vector.length, encodeVector(vector), updatedAt);
    await this.trim();
  }

  async invalidateModel(modelKey: string): Promise<void> {
    if (!this.db) return;
    this.requireDb().prepare("DELETE FROM vector_cache WHERE model_key = ?").run(modelKey);
  }

  async clear(): Promise<void> {
    if (!this.db) return;
    this.requireDb().exec("DELETE FROM vector_cache;");
  }

  async trim(): Promise<void> {
    if (!this.db) return;
    const db = this.requireDb();
    const countRow = db.prepare("SELECT COUNT(*) AS n FROM vector_cache").get();
    const count = Number(countRow?.n ?? 0);
    const bytesRow = db
      .prepare("SELECT COALESCE(SUM(LENGTH(vector)), 0) AS b FROM vector_cache")
      .get();
    const bytes = Number(bytesRow?.b ?? 0);
    if (count <= this.maxEntries && bytes <= this.maxBytes) return;
    // 一次 trim 内同时满足条数与字节上限：按最旧优先累计，删除到覆盖两项超额
    // （并保留 10% 摊销批量，避免每写一条都扫描/删除），修复变长向量下只删
    // 固定条数导致字节上限仍被突破的问题。
    const countTarget =
      count > this.maxEntries ? Math.max(count - this.maxEntries, Math.ceil(count * 0.1)) : 0;
    const bytesTarget =
      bytes > this.maxBytes ? Math.max(bytes - this.maxBytes, Math.ceil(bytes * 0.1)) : 0;
    const rows = db
      .prepare(
        `WITH ordered AS (
           SELECT rowid AS rid,
                  LENGTH(vector) AS b,
                  ROW_NUMBER() OVER (ORDER BY updated_at ASC, rowid ASC) AS rn,
                  SUM(LENGTH(vector)) OVER (
                    ORDER BY updated_at ASC, rowid ASC
                    ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
                  ) AS cum
           FROM vector_cache
         )
         SELECT rid FROM ordered
         WHERE rn <= ? OR (cum - b) < ?`,
      )
      .all(countTarget, bytesTarget);
    const del = db.prepare("DELETE FROM vector_cache WHERE rowid = ?");
    for (const row of rows) del.run(row.rid);
  }

  async stats(): Promise<VectorCacheStats> {
    if (!this.db) return { entries: 0, bytes: 0, models: 0 };
    try {
      const row = this.requireDb()
        .prepare(
          "SELECT COUNT(*) AS n, COALESCE(SUM(LENGTH(vector)), 0) AS b, COUNT(DISTINCT model_key) AS m FROM vector_cache",
        )
        .get();
      return {
        entries: Number(row?.n ?? 0),
        bytes: Number(row?.b ?? 0),
        models: Number(row?.m ?? 0),
      };
    } catch {
      return { entries: 0, bytes: 0, models: 0 };
    }
  }
}
