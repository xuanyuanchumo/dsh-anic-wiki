/**
 * 受管知识资产枚举：页面、证据快照、raw 元数据、知识包锁与仓库协议清单。
 * 职责：为备份与迁移提供确定性文件清单（相对路径 + 字节 + 哈希），不触碰派生库/队列/隐藏治理目录。
 * 边界：仅读取 guard 允许根内普通文件；拒绝符号链接；跳过隐藏目录与其他非受管文件。
 * 失败模式：路径越界/符号链接抛 AW_PATH_DENIED；条目或总量超限抛 AW_STORAGE_QUOTA。
 * 质量属性：FR-47、FR-48、SEC-02、REL-05。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { DomainError } from "../contracts/errors";
import { BACKUP_MAX_BYTES, BACKUP_MAX_FILES, MAX_SOURCE_BYTES } from "../contracts/constants";
import { sha256Hex } from "../core/hash";
import type { FileGuard } from "../stores/file-guard";
import type { RuntimePaths } from "./storage-paths";

export type ManagedAssetKind = "page" | "snapshot" | "raw" | "lock" | "manifest";

export interface ManagedAsset {
  rel: string;
  kind: ManagedAssetKind;
  bytes: number;
  sha256: string;
  data: Buffer;
}

export interface ManagedAssetCounts {
  pages: number;
  snapshots: number;
  raw: number;
  other: number;
}

export interface ManagedAssetSet {
  assets: ManagedAsset[];
  totalBytes: number;
  counts: ManagedAssetCounts;
}

const MAX_DEPTH = 8;
const ROOT_FILES: Array<{ name: string; kind: ManagedAssetKind }> = [
  { name: "packs.lock.json", kind: "lock" },
  { name: "anic-wiki-repo.json", kind: "manifest" },
];

function denied(message: string, fix: string): DomainError {
  return new DomainError("AW_PATH_DENIED", message, fix);
}

function toPosix(rel: string): string {
  return rel.split(path.sep).join("/");
}

function kindFor(rel: string): ManagedAssetKind | undefined {
  if (rel.startsWith("sources/") && rel.endsWith(".md")) return "snapshot";
  if (rel.startsWith("vault/sources/") && rel.endsWith(".md")) return "snapshot";
  if (rel.startsWith("raw/") && rel.endsWith(".json")) return "raw";
  // v0.3 旧布局 raw 元数据位于 vault/raw/*.json，需纳入备份/迁移与类型统计。
  if (rel.startsWith("vault/raw/") && rel.endsWith(".json")) return "raw";
  if (rel.startsWith("vault/") && rel.endsWith(".md")) return "page";
  return undefined;
}

async function readAsset(
  guard: FileGuard,
  abs: string,
  rel: string,
  kind: ManagedAssetKind,
): Promise<ManagedAsset> {
  let resolved: Awaited<ReturnType<FileGuard["resolveReadable"]>>;
  try {
    resolved = await guard.resolveReadable(abs, { maxBytes: MAX_SOURCE_BYTES });
  } catch (err) {
    if (err instanceof DomainError && err.code === "AW_PATH_DENIED") {
      throw denied("受管知识目录包含符号链接或非普通文件", "移除符号链接后重新执行备份或迁移");
    }
    throw err;
  }
  const data = await fs.readFile(resolved.realPath);
  return { rel, kind, bytes: data.byteLength, sha256: sha256Hex(data), data };
}

async function walk(
  guard: FileGuard,
  baseDir: string,
  relPrefix: string,
  depth: number,
  out: ManagedAsset[],
  limits: { totalBytes: number },
): Promise<void> {
  if (depth > MAX_DEPTH) {
    throw new DomainError("AW_STORAGE_QUOTA", "受管目录层级过深", "整理知识目录结构后重试");
  }
  const entries = await guard.listDir(baseDir);
  for (const name of entries.sort()) {
    if (name.startsWith(".")) continue;
    const abs = path.join(baseDir, name);
    const rel = toPosix(path.join(relPrefix, name));
    let lstat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      lstat = await fs.lstat(abs);
    } catch {
      continue;
    }
    if (lstat.isSymbolicLink()) {
      throw denied("受管知识目录包含符号链接", "移除符号链接后重新执行备份或迁移");
    }
    if (lstat.isDirectory()) {
      await walk(guard, abs, rel, depth + 1, out, limits);
      continue;
    }
    if (!lstat.isFile()) continue;
    const kind = kindFor(rel);
    if (!kind) continue;
    if (out.length >= BACKUP_MAX_FILES) {
      throw new DomainError(
        "AW_STORAGE_QUOTA",
        "受管知识文件数量超过备份上限",
        "清理冗余文件后重试",
      );
    }
    const asset = await readAsset(guard, abs, rel, kind);
    limits.totalBytes += asset.bytes;
    if (limits.totalBytes > BACKUP_MAX_BYTES) {
      throw new DomainError("AW_STORAGE_QUOTA", "受管知识总量超过备份上限", "清理冗余文件后重试");
    }
    out.push(asset);
  }
}

/** 枚举受管知识资产；页面/快照/raw 总量与文件数受备份上限约束。 */
export async function collectManagedAssets(deps: {
  paths: RuntimePaths;
  guard: FileGuard;
}): Promise<ManagedAssetSet> {
  const { paths, guard } = deps;
  const assets: ManagedAsset[] = [];
  const limits = { totalBytes: 0 };
  const roots: Array<[string, string]> = [
    [paths.vaultDir, "vault"],
    [paths.sourcesDir, "sources"],
    [paths.rawDir, "raw"],
  ];
  for (const [dir, prefix] of roots) {
    await walk(guard, dir, prefix, 0, assets, limits);
  }
  for (const rootFile of ROOT_FILES) {
    const abs = path.join(paths.knowledgeRoot, rootFile.name);
    let stat: Awaited<ReturnType<typeof fs.lstat>>;
    try {
      stat = await fs.lstat(abs);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) {
      throw denied("知识根协议文件是符号链接", "移除符号链接后重新执行备份或迁移");
    }
    if (!stat.isFile()) continue;
    if (assets.length >= BACKUP_MAX_FILES) {
      throw new DomainError(
        "AW_STORAGE_QUOTA",
        "受管知识文件数量超过备份上限",
        "清理冗余文件后重试",
      );
    }
    const asset = await readAsset(guard, abs, rootFile.name, rootFile.kind);
    limits.totalBytes += asset.bytes;
    if (limits.totalBytes > BACKUP_MAX_BYTES) {
      throw new DomainError("AW_STORAGE_QUOTA", "受管知识总量超过备份上限", "清理冗余文件后重试");
    }
    assets.push(asset);
  }
  assets.sort((a, b) => a.rel.localeCompare(b.rel));
  const counts: ManagedAssetCounts = { pages: 0, snapshots: 0, raw: 0, other: 0 };
  for (const asset of assets) {
    if (asset.kind === "page") counts.pages += 1;
    else if (asset.kind === "snapshot") counts.snapshots += 1;
    else if (asset.kind === "raw") counts.raw += 1;
    else counts.other += 1;
  }
  return { assets, totalBytes: limits.totalBytes, counts };
}
