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

export interface RawPointerFile {
  docId: string;
  file: string;
  dir: string;
  legacy: boolean;
}

/**
 * 合并列出主布局 raw/<docId>.json 与 v0.3 旧布局 vault/raw/<docId>.json。
 * 同一 docId 以主布局优先；任一目录不可读时标记不可对账，避免误删孤儿；
 * 即使主目录不可读仍尽力扫描旧布局，保证升级用户可重建快照。
 */
export async function listRawPointerFiles(
  guard: FileGuard,
  paths: RuntimePaths,
  warn?: (message: string) => void,
): Promise<{ files: RawPointerFile[]; reconcilable: boolean }> {
  const primaryDir = path.resolve(paths.rawDir);
  const legacyDir = path.resolve(paths.vaultDir, "raw");
  let reconcilable = true;
  let primaryEntries: string[] = [];
  try {
    primaryEntries = await guard.listDir(primaryDir);
  } catch {
    reconcilable = false;
    warn?.("anic-wiki: 主 raw 目录不可读，跳过孤儿对账");
  }
  let legacyEntries: string[] = [];
  if (legacyDir !== primaryDir) {
    try {
      legacyEntries = await guard.listDir(legacyDir);
    } catch {
      // 旧布局是兼容读取来源；异常时保留索引文档，不执行孤儿删除。
      reconcilable = false;
      warn?.("anic-wiki: 旧版 vault/raw 目录不可读，跳过孤儿对账");
    }
  }
  const byDoc = new Map<string, RawPointerFile>();
  const collect = (dir: string, entries: string[], legacy: boolean): void => {
    for (const file of [...entries].sort()) {
      if (!file.endsWith(".json")) continue;
      const docId = file.slice(0, -5);
      if (!/^[a-f0-9]{16}$/.test(docId)) continue;
      if (!byDoc.has(docId)) byDoc.set(docId, { docId, file, dir, legacy });
    }
  };
  collect(primaryDir, primaryEntries, false);
  collect(legacyDir, legacyEntries, true);
  return {
    files: [...byDoc.values()].sort((a, b) => (a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0)),
    reconcilable,
  };
}

function rawPackId(raw: RawRecord): string | undefined {
  if (raw.sourceMeta && typeof raw.sourceMeta === "object" && !Array.isArray(raw.sourceMeta)) {
    const packId = (raw.sourceMeta as Record<string, unknown>).packId;
    if (typeof packId === "string" && packId.trim()) return packId.trim();
  }
  if (typeof raw.sourcePath === "string" && raw.sourcePath.startsWith("pack:")) {
    const rest = raw.sourcePath.slice(5);
    const sep = rest.indexOf(":");
    if (sep > 0) return rest.slice(0, sep);
  }
  return undefined;
}

/** 扫描 raw/*.json（含 v0.3 vault/raw 旧布局），校验 sources/<docId>.md 哈希并重建/更新索引，同时移除 no-longer-present 的孤儿文档（FR-60）。 */
export async function rebuildIndexFromSnapshots(deps: {
  importer: Pick<ImportService, "planSyntheticImport" | "executeImport">;
  index: Pick<LexicalIndex, "listDocuments"> & Pick<Partial<LexicalIndex>, "deleteDocument">;
  guard: FileGuard;
  paths: RuntimePaths;
  warn?: (message: string) => void;
  /** 知识包启用状态查询：已停用/未配置的知识包快照不复活，并从索引对账移除。 */
  isPackEnabled?: (packId: string) => Promise<boolean> | boolean;
}): Promise<SnapshotRebuildStats> {
  const { importer, index, guard, paths, warn, isPackEnabled } = deps;
  const excludedDocIds = new Set<string>();
  const stats: SnapshotRebuildStats = {
    scanned: 0,
    restored: 0,
    unchanged: 0,
    failed: 0,
    stale: 0,
    removed: 0,
  };
  const { files: rawFiles, reconcilable } = await listRawPointerFiles(guard, paths, warn);
  if (!reconcilable && rawFiles.length === 0) return stats;
  const existing = new Map<string, { sha256: string }>();
  try {
    for (const doc of await index.listDocuments()) existing.set(doc.docId, { sha256: doc.sha256 });
  } catch {
    /* 索引不可用时仍尝试重建 */
  }
  for (const entry of rawFiles) {
    const { docId, file, dir, legacy } = entry;
    stats.scanned += 1;
    try {
      const rawText = await guard.readTextIfExists(path.join(dir, file), {
        maxBytes: 512 * 1024,
      });
      if (rawText === undefined) continue;
      const raw = JSON.parse(rawText) as RawRecord;
      if (raw.docId !== undefined && raw.docId !== docId) {
        stats.stale += 1;
        warn?.(`anic-wiki: raw 指针 docId 与文件名不一致 ${docId}`);
        continue;
      }
      if (isPackEnabled && normalizeDocumentSourceType(raw.sourceType) === "pack") {
        const packId = rawPackId(raw);
        if (packId && !(await isPackEnabled(packId))) {
          excludedDocIds.add(docId);
          continue;
        }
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
      if (text === undefined && legacy) {
        // 旧布局 vault/raw 通常配 vault/sources；若快照被迁至主 sources/，上面的主读取已命中。
        stats.stale += 1;
        warn?.(`anic-wiki: 旧版快照缺失 ${docId}`);
        continue;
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
  // 第二轮：识别索引中存在、但 raw/ 与 vault/raw/ 均无对应 .json 的孤儿文档（仓库删除/同步移除）。
  const presentDocIds = new Set(rawFiles.map((entry) => entry.docId));
  const orphans = [...existing.keys()].filter(
    (docId) => !presentDocIds.has(docId) || excludedDocIds.has(docId),
  );
  if (!reconcilable) {
    if (orphans.length > 0) warn?.("anic-wiki: raw 目录不可读，跳过孤儿对账");
    return stats;
  }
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
