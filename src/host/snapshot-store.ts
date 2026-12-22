/**
 * 可移植证据快照与启动重建：sources/<docId>.md + raw/<docId>.json 元数据。
 * 职责：portable 策略写归一化正文与 sha256；workspace_scan/pages_only 仅元数据；索引为空时由快照重建。
 * 边界：仅操作 16 位 hex docId 对应受管文件；不覆盖用户页面；校验哈希不等标 stale_source 并跳过。
 * 失败模式：快照写入失败仅返回 warning 并写 snapshot:false 指针，不阻断导入；重建单篇失败隔离。
 * 质量属性：FR-43、REL-04、REL-05、SEC-02、SEC-03。
 */
import path from "node:path";
import type { ImportService, ImportResult } from "../engines/import-service";
import type { LexicalIndex } from "../contracts/ports";
import type { FileGuard } from "../stores/file-guard";
import { MAX_SOURCE_BYTES } from "../contracts/constants";
import { sha256Hex, utf8ByteLength } from "../core/hash";
import {
  normalizeDocumentSourceType,
  sanitizeSourceMeta,
  type DocumentSourceMeta,
  type DocumentSourceType,
} from "../shared/document-source";
import { normalizeKnowledgeBaseId, DEFAULT_KB_ID } from "../shared/knowledge-bases";
import type { SnapshotPolicy } from "../shared/storage-config";
import type { RuntimePaths } from "./storage-paths";

export interface SnapshotMeta {
  path: string;
  sha256: string;
  bytes: number;
}

export interface SnapshotWriteOutcome {
  snapshot: SnapshotMeta | false;
  warning?: string;
}

export function snapshotRelPath(docId: string): string {
  return `sources/${docId}.md`;
}

export function shouldWriteSnapshot(
  sourceType: DocumentSourceType,
  policy: SnapshotPolicy,
): boolean {
  return policy === "portable" && sourceType !== "workspace_scan";
}

export function buildRawPointer(
  info: ImportResult,
  snapshot: SnapshotMeta | false,
  importedAt: string,
  sourcePath?: string,
): Record<string, unknown> {
  return {
    docId: info.docId,
    sourceName: info.sourceName,
    ...(sourcePath ? { sourcePath } : {}),
    sha256: info.sha256,
    chunks: info.chunks,
    importedAt,
    kbId: info.kbId,
    sourceType: info.sourceType,
    sourceMeta: info.sourceMeta,
    snapshot,
  };
}

export async function writeSnapshot(input: {
  docId: string;
  text: string;
  sourceType: DocumentSourceType;
  policy: SnapshotPolicy;
  guard: FileGuard;
  sourcesDir: string;
}): Promise<SnapshotWriteOutcome> {
  const { docId, text, sourceType, policy, guard, sourcesDir } = input;
  if (!/^[a-f0-9]{16}$/.test(docId)) {
    return { snapshot: false, warning: "invalid_doc_id" };
  }
  if (!shouldWriteSnapshot(sourceType, policy)) return { snapshot: false };
  if (typeof text !== "string" || text.length === 0)
    return { snapshot: false, warning: "empty_text" };
  const bytes = utf8ByteLength(text);
  if (bytes > MAX_SOURCE_BYTES) return { snapshot: false, warning: "snapshot_too_large" };
  const normalized = text.replace(/\r\n/g, "\n");
  const sha256 = sha256Hex(normalized);
  const relPath = snapshotRelPath(docId);
  const target = path.join(sourcesDir, `${docId}.md`);
  try {
    await guard.atomicWrite(target, normalized, { maxBytes: MAX_SOURCE_BYTES });
    return { snapshot: { path: relPath, sha256, bytes: utf8ByteLength(normalized) } };
  } catch (err) {
    return {
      snapshot: false,
      warning: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface SnapshotRebuildStats {
  scanned: number;
  restored: number;
  unchanged: number;
  failed: number;
  stale: number;
  /** 仓库中已无 raw 指针、已从索引移除的孤儿文档数（FR-60）。 */
  removed: number;
}

interface RawRecord {
  docId?: unknown;
  sourceName?: unknown;
  sourcePath?: unknown;
  sha256?: unknown;
  chunks?: unknown;
  kbId?: unknown;
  sourceType?: unknown;
  sourceMeta?: unknown;
  snapshot?: unknown;
}

export function parseSnapshot(raw: unknown, docId: string): SnapshotMeta | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  if (obj.path !== snapshotRelPath(docId)) return undefined;
  if (typeof obj.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(obj.sha256)) return undefined;
  if (typeof obj.bytes !== "number" || !Number.isInteger(obj.bytes) || obj.bytes <= 0)
    return undefined;
  return { path: obj.path, sha256: obj.sha256, bytes: obj.bytes };
}

/** 扫描 raw/*.json，校验 sources/<docId>.md 哈希并重建/更新索引，同时移除 no-longer-present 的孤儿文档（FR-60）。 */
export async function rebuildIndexFromSnapshots(deps: {
  importer: Pick<ImportService, "planSyntheticImport" | "executeImport">;
  index: Pick<LexicalIndex, "listDocuments"> & Pick<Partial<LexicalIndex>, "deleteDocument">;
  guard: FileGuard;
  paths: RuntimePaths;
  warn?: (message: string) => void;
}): Promise<SnapshotRebuildStats> {
  const { importer, index, guard, paths, warn } = deps;
  const stats: SnapshotRebuildStats = {
    scanned: 0,
    restored: 0,
    unchanged: 0,
    failed: 0,
    stale: 0,
    removed: 0,
  };
  let entries: string[];
  try {
    entries = await guard.listDir(paths.rawDir);
  } catch {
    return stats;
  }
  const existing = new Map<string, { sha256: string }>();
  try {
    for (const doc of await index.listDocuments()) existing.set(doc.docId, { sha256: doc.sha256 });
  } catch {
    /* 索引不可用时仍尝试重建 */
  }
  for (const file of entries.sort()) {
    if (!file.endsWith(".json")) continue;
    const docId = file.slice(0, -5);
    if (!/^[a-f0-9]{16}$/.test(docId)) continue;
    stats.scanned += 1;
    try {
      const rawText = await guard.readTextIfExists(path.join(paths.rawDir, file), {
        maxBytes: 512 * 1024,
      });
      if (rawText === undefined) continue;
      const raw = JSON.parse(rawText) as RawRecord;
      if (raw.docId !== undefined && raw.docId !== docId) {
        stats.stale += 1;
        continue;
      }
      const snapshot = parseSnapshot(raw.snapshot, docId);
      if (!snapshot) continue;
      const snapPath = path.join(paths.sourcesDir, `${docId}.md`);
      let text = await guard.readTextIfExists(snapPath, { maxBytes: MAX_SOURCE_BYTES });
      if (text === undefined) {
        // v0.3 旧布局兼容：vault/raw/<docId>.json 引用的同源快照可能位于 vault/sources/
        const legacySnap = path.join(paths.vaultDir, "sources", `${docId}.md`);
        if (legacySnap !== snapPath) {
          text = await guard.readTextIfExists(legacySnap, { maxBytes: MAX_SOURCE_BYTES });
        }
      }
      if (text === undefined) {
        stats.stale += 1;
        warn?.(`anic-wiki: 快照缺失 ${docId}`);
        continue;
      }
      const normalized = text.replace(/\r\n/g, "\n");
      if (
        sha256Hex(normalized) !== snapshot.sha256 ||
        utf8ByteLength(normalized) !== snapshot.bytes
      ) {
        stats.stale += 1;
        warn?.(`anic-wiki: 快照哈希不一致（stale_source）${docId}`);
        continue;
      }
      const current = existing.get(docId);
      if (current && current.sha256 === snapshot.sha256) {
        stats.unchanged += 1;
        continue;
      }
      const sourceType = normalizeDocumentSourceType(raw.sourceType);
      const kbId = normalizeKnowledgeBaseId(raw.kbId) ?? DEFAULT_KB_ID;
      const sourceName =
        typeof raw.sourceName === "string" && raw.sourceName.trim()
          ? raw.sourceName.trim().slice(0, 200)
          : `${docId}.md`;
      const sourcePath =
        typeof raw.sourcePath === "string" && raw.sourcePath.trim()
          ? raw.sourcePath.trim().slice(0, 1024)
          : `snapshot:${docId}`;
      const sourceMeta: DocumentSourceMeta = sanitizeSourceMeta(raw.sourceMeta);
      const plan = await importer.planSyntheticImport({
        docId,
        sourceName,
        sourcePath,
        sourceType,
        sourceMeta,
        text: normalized,
        kbId,
        replace: true,
      });
      if (plan.kind === "unchanged") {
        stats.unchanged += 1;
        continue;
      }
      const result = await importer.executeImport(plan);
      if (result.outcome === "unchanged") stats.unchanged += 1;
      else stats.restored += 1;
    } catch (err) {
      stats.failed += 1;
      warn?.(
        `anic-wiki: 快照重建失败 ${docId}：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  // 第二轮：识别索引中存在、但 raw/ 已无对应 .json 的孤儿文档（仓库删除/同步移除）。
  const presentDocIds = new Set<string>();
  for (const file of entries) {
    if (!file.endsWith(".json")) continue;
    const docId = file.slice(0, -5);
    if (/^[a-f0-9]{16}$/.test(docId)) presentDocIds.add(docId);
  }
  const orphans = [...existing.keys()].filter((docId) => !presentDocIds.has(docId));
  for (const docId of orphans.sort()) {
    if (typeof index.deleteDocument !== "function") {
      warn?.(`anic-wiki: 当前索引不支持删除文档，跳过孤儿对账 ${docId}`);
      continue;
    }
    try {
      const deleted = await index.deleteDocument(docId);
      if (deleted) stats.removed += 1;
    } catch (err) {
      stats.failed += 1;
      warn?.(
        `anic-wiki: 移除孤儿文档失败 ${docId}：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return stats;
}
