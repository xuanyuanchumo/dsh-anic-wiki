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

/**
 * 把归档写入 backups/ 并返回最终文件名（BAK-1，ANIC-69）。
 *
 * 为什么不能"先 lstat 探名、再 atomicWrite"：`atomicWrite` 末尾是 `rename`，会**替换**
 * 已存在的目标。同秒内两次备份（UI 连点、定时任务与手工并发）会拿到同一候选名，
 * 第二次静默覆盖第一次——`BackupResult.sha256` 与磁盘内容不再对应，用户以为留了两份
 * 实际只有一份。备份是最后一道数据防线，这种静默丢份代价最高。
 *
 * 改为**独占创建占位**：用 `fs.open(candidate, "wx")` 先原子抢名（O_EXCL 保证并发下
 * 只有一个赢家），抢到后写入内容；冲突则换下一个候选名。占位成功后即使后续写入失败，
 * 也只会留下一个本次的残文件，绝不会覆盖他人归档。
 */
async function writeUniqueBackup(
  backupsDir: string,
  base: string,
  archive: Buffer,
): Promise<string> {
  // 直接写文件绕过了 FileGuard.atomicWrite 的体积上限，故在此显式校验，
  // 避免"上游改了 buildTarGz 上限"时写出超预算归档（纵深防御）。
  const maxBytes = BACKUP_MAX_BYTES + 1024 * 1024;
  if (archive.byteLength > maxBytes) {
    throw new DomainError("AW_WRITE_TOO_LARGE", "备份归档超过写入上限", "清理体积后重试");
  }
  for (let i = 0; i < 20; i += 1) {
    const name = i === 0 ? `${base}.tar.gz` : `${base}-${i + 1}.tar.gz`;
    const target = path.join(backupsDir, name);
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      // O_EXCL：并发下只有一方创建成功，这是唯一可靠的"抢名"语义。
      handle = await fs.open(target, "wx", 0o600);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === "EEXIST") continue; // 名字已被占：换下一个候选
      if (err instanceof DomainError) throw err;
      throw new DomainError(
        "AW_DEGRADED",
        "备份归档写入失败",
        "检查数据根 backups 目录权限与磁盘空间后重试",
      );
    }
    try {
      await handle.writeFile(archive);
      await handle.sync();
      await handle.close();
      handle = undefined;
      return name;
    } catch (err) {
      if (handle) await handle.close().catch(() => undefined);
      // 本次刚抢占的残文件由自己清理，不影响他人归档
      await fs.rm(target, { force: true }).catch(() => undefined);
      if (err instanceof DomainError) throw err;
      throw new DomainError(
        "AW_DEGRADED",
        "备份归档写入失败",
        "检查数据根 backups 目录权限与磁盘空间后重试",
      );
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
    const name = await writeUniqueBackup(
      backupsDir,
      `anic-wiki-backup-${stampFor(createdAtDate)}`,
      archive,
    );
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
