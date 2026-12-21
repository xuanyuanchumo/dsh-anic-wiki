/**
 * 知识备份导出：把页面、证据快照、raw 元数据与协议清单打成确定性 tar.gz，并写入清单索引。
 * 职责：显式备份动作；生成 backups/anic-wiki-backup-<时间>.tar.gz；返回相对路径与哈希。
 * 边界：不包含 derived 派生库、向量缓存、队列、隐藏治理目录、绝对路径或凭据；不删除旧备份。
 * 失败模式：超限抛 AW_STORAGE_QUOTA；写入/编码失败抛 AW_DEGRADED；不触碰源文件。
 * 质量属性：FR-47、REL-05、SEC-02、SEC-03。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { DomainError, asDomainError } from "../contracts/errors";
import { BACKUP_MAX_BYTES, BACKUP_SCHEMA_VERSION } from "../contracts/constants";
import { canonicalJson, sha256Hex } from "../core/hash";
import type { FileGuard } from "../stores/file-guard";
import type { StorageMode, SnapshotPolicy } from "../shared/storage-config";
import { buildTarGz, type TarGzEntry } from "./backup-tar";
import { collectManagedAssets, type ManagedAssetCounts } from "./storage-assets";
import type { RuntimePaths } from "./storage-paths";

export interface BackupResult {
  file: string;
  createdAt: string;
  bytes: number;
  sha256: string;
  fileCount: number;
  totalBytes: number;
  counts: ManagedAssetCounts;
}

function stampFor(date: Date): string {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

async function pickBackupName(guard: FileGuard, backupsDir: string, base: string): Promise<string> {
  for (let i = 0; i < 20; i += 1) {
    const name = i === 0 ? `${base}.tar.gz` : `${base}-${i + 1}.tar.gz`;
    try {
      await fs.lstat(path.join(backupsDir, name));
    } catch {
      return name;
    }
  }
  throw new DomainError("AW_STORAGE_QUOTA", "同时间戳备份数量过多", "稍后重试或清理旧备份");
}

/** 生成备份归档；只读源知识资产，写入 <dataRoot>/backups。 */
export async function createStorageBackup(input: {
  paths: RuntimePaths;
  guard: FileGuard;
  now: () => Date;
  mode: StorageMode;
  snapshotPolicy: SnapshotPolicy;
}): Promise<BackupResult> {
  const { paths, guard } = input;
  const createdAtDate = input.now();
  const createdAt = createdAtDate.toISOString();
  const assetSet = await collectManagedAssets({ paths, guard });
  const files = assetSet.assets.map((asset) => ({
    path: asset.rel,
    kind: asset.kind,
    sha256: asset.sha256,
    bytes: asset.bytes,
  }));
  const manifest = {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    kind: "anic-wiki-backup",
    createdAt,
    mode: input.mode,
    snapshotPolicy: input.snapshotPolicy,
    counts: {
      files: assetSet.assets.length,
      bytes: assetSet.totalBytes,
      pages: assetSet.counts.pages,
      snapshots: assetSet.counts.snapshots,
      raw: assetSet.counts.raw,
      other: assetSet.counts.other,
    },
    files,
  };
  const entries: TarGzEntry[] = [
    { path: "manifest.json", data: Buffer.from(`${canonicalJson(manifest)}\n`, "utf8") },
    ...assetSet.assets.map((asset) => ({
      path: `files/${asset.rel}`,
      data: asset.data,
    })),
  ];
  let archive: Buffer;
  try {
    archive = buildTarGz(entries, Math.floor(createdAtDate.getTime() / 1000));
  } catch (err) {
    throw asDomainError(err);
  }
  const backupsDir = path.join(paths.dataRoot, "backups");
  try {
    await guard.ensureDir(backupsDir);
    const name = await pickBackupName(
      guard,
      backupsDir,
      `anic-wiki-backup-${stampFor(createdAtDate)}`,
    );
    await guard.atomicWrite(path.join(backupsDir, name), archive, {
      maxBytes: BACKUP_MAX_BYTES + 1024 * 1024,
    });
    return {
      file: `backups/${name}`,
      createdAt,
      bytes: archive.byteLength,
      sha256: sha256Hex(archive),
      fileCount: assetSet.assets.length,
      totalBytes: assetSet.totalBytes,
      counts: { ...assetSet.counts },
    };
  } catch (err) {
    if (err instanceof DomainError) throw err;
    throw new DomainError(
      "AW_DEGRADED",
      "备份归档写入失败",
      "检查数据根 backups 目录权限与磁盘空间后重试",
    );
  }
}
