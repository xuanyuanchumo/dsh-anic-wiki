/**
 * 知识存储迁移向导：预览 → 确认（planToken）→ 复制受管资产 → 逐文件哈希校验；保留旧目录。
 * 职责：支持 local/git 目标数据根迁移；不复制派生库、缓存、队列、观测与 .git 历史。
 * 边界：目标必须在授权根内、不得与现有根重叠、必须不存在或为空目录；失败只清理本次新建内容。
 * 失败模式：token 过期/目标冲突抛 AW_STORAGE_REPO_CONFLICT；越权抛 AW_PATH_DENIED；校验失败抛 AW_DEGRADED。
 * 质量属性：FR-48、REL-05、SEC-02、SEC-03。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { DomainError } from "../contracts/errors";
import { MAX_SOURCE_BYTES } from "../contracts/constants";
import { canonicalJson, sha256Hex } from "../core/hash";
import type { FileGuard } from "../stores/file-guard";
import { collectManagedAssets } from "./storage-assets";
import { assertNoSymlinkAncestors, type RuntimePaths } from "./storage-paths";

export type MigrateTargetMode = "local" | "git";

export interface MigrateRequest {
  targetRoot?: unknown;
  targetMode?: unknown;
  confirm?: unknown;
  planToken?: unknown;
}

export interface MigratePreview {
  preview: true;
  targetRoot: string;
  targetKnowledgeRoot: string;
  targetMode: MigrateTargetMode;
  fileCount: number;
  totalBytes: number;
  counts: { pages: number; snapshots: number; raw: number; other: number };
  warnings: string[];
  planToken: string;
  configPatch: { storage: { dataRoot: string; mode: MigrateTargetMode } };
}

export interface MigrateResult {
  migrated: true;
  targetRoot: string;
  targetKnowledgeRoot: string;
  targetMode: MigrateTargetMode;
  files: number;
  totalBytes: number;
  verified: number;
  oldRootRetained: true;
  configPatch: { storage: { dataRoot: string; mode: MigrateTargetMode } };
  nextSteps: string[];
}

function conflict(message: string, fix: string): DomainError {
  return new DomainError("AW_STORAGE_REPO_CONFLICT", message, fix);
}

function parseTargetMode(raw: unknown, fallback: MigrateTargetMode): MigrateTargetMode {
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (raw === "local" || raw === "git") return raw;
  throw new DomainError("AW_BAD_REQUEST", "targetMode 仅支持 local 或 git", "检查迁移参数");
}

function parseTargetRoot(raw: unknown, cwd: string): string {
  if (typeof raw !== "string" || raw.trim() === "" || raw.length > 1024 || raw.includes("\0")) {
    throw new DomainError("AW_BAD_REQUEST", "migrate 需要合法的 targetRoot", "传入目标数据根目录");
  }
  const resolved = path.resolve(cwd, raw.trim());
  if (!path.isAbsolute(resolved)) {
    throw new DomainError(
      "AW_PATH_DENIED",
      "目标路径必须是绝对路径或相对工作区的路径",
      "检查 targetRoot",
    );
  }
  return resolved;
}

function overlaps(guard: FileGuard, a: string, b: string): boolean {
  return guard.isInside(a, b) || guard.isInside(b, a);
}

async function assertTargetEmpty(targetRoot: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(targetRoot);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw conflict("目标数据根不是普通目录", "选择新的空目录作为迁移目标");
    }
    const entries = await fs.readdir(targetRoot);
    if (entries.length > 0) {
      throw conflict("目标数据根非空，拒绝覆盖", "选择不存在或空目录作为迁移目标");
    }
    return true;
  } catch (err) {
    if (err instanceof DomainError) throw err;
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}

async function cleanupPartial(input: {
  guard: FileGuard;
  written: string[];
  dirs: Set<string>;
  targetRoot: string;
  targetExisted: boolean;
}): Promise<void> {
  for (const file of [...input.written].reverse()) {
    await input.guard.remove(file).catch(() => undefined);
  }
  const dirs = [...input.dirs].sort((a, b) => b.length - a.length);
  for (const dir of dirs) {
    if (dir === input.targetRoot) continue;
    await fs.rmdir(dir).catch(() => undefined);
  }
  if (!input.targetExisted) {
    await input.guard.removeDir(input.targetRoot).catch(() => undefined);
  }
}

/** 执行迁移预览或确认复制；旧数据根与旧知识根始终保留。 */
export async function migrateStorage(input: {
  paths: RuntimePaths;
  guard: FileGuard;
  cwd: string;
  request: MigrateRequest;
}): Promise<MigratePreview | MigrateResult> {
  const { paths, guard, cwd, request } = input;
  const targetMode = parseTargetMode(request.targetMode, paths.mode);
  const targetRoot = parseTargetRoot(request.targetRoot, cwd);
  const targetKnowledgeRoot =
    targetMode === "git" ? path.join(targetRoot, "knowledge") : targetRoot;
  const currentRoots = [paths.dataRoot, paths.knowledgeRoot, paths.derivedDir];
  for (const current of currentRoots) {
    if (overlaps(guard, targetRoot, current) || overlaps(guard, targetKnowledgeRoot, current)) {
      throw conflict("目标目录与当前存储/派生目录重叠", "选择与现有存储目录分离的新目录");
    }
  }
  if (!guard.roots.some((root) => guard.isInside(targetRoot, root))) {
    throw new DomainError(
      "AW_PATH_DENIED",
      "迁移目标不在授权根内",
      "选择工作区、用户主目录或 DSH_HOME 内的目录",
    );
  }
  await assertNoSymlinkAncestors(targetRoot);
  await assertNoSymlinkAncestors(targetKnowledgeRoot);
  const targetExisted = await assertTargetEmpty(targetRoot);
  const assetSet = await collectManagedAssets({ paths, guard });
  const planToken = sha256Hex(
    canonicalJson({
      from: paths.knowledgeRoot,
      to: targetRoot,
      mode: targetMode,
      files: assetSet.assets.map((asset) => [asset.rel, asset.sha256]),
    }),
  ).slice(0, 32);
  const warnings: string[] = [
    "不复制 derived 派生库、向量缓存、队列、观测与本地治理目录；切换后首次启动将按证据快照重建索引。",
    "旧知识根与旧数据目录保持不变，不会自动删除。",
  ];
  if (paths.mode === "git") {
    warnings.push("不复制旧 .git 提交历史；如需保留历史请继续使用原仓库或从远端重新克隆。");
  }
  const configPatch = { storage: { dataRoot: targetRoot, mode: targetMode } };
  const preview: MigratePreview = {
    preview: true,
    targetRoot,
    targetKnowledgeRoot,
    targetMode,
    fileCount: assetSet.assets.length,
    totalBytes: assetSet.totalBytes,
    counts: { ...assetSet.counts },
    warnings,
    planToken,
    configPatch,
  };
  if (request.confirm !== true) return preview;
  if (typeof request.planToken !== "string" || request.planToken !== planToken) {
    throw conflict(
      "迁移确认 token 缺失或已过期（源知识可能已变化）",
      "重新执行 migrate 预览后再确认",
    );
  }
  if ((await assertTargetEmpty(targetRoot)) !== targetExisted) {
    throw conflict("目标目录状态在预览后发生变化", "重新执行 migrate 预览");
  }
  guard.addRoot(targetRoot);
  const written: string[] = [];
  const dirs = new Set<string>([targetRoot, targetKnowledgeRoot]);
  let verified = 0;
  try {
    await guard.ensureDir(targetRoot);
    await guard.ensureDir(targetKnowledgeRoot);
    for (const asset of assetSet.assets) {
      const dest = path.join(targetKnowledgeRoot, ...asset.rel.split("/"));
      let cur = path.dirname(dest);
      while (cur.length > targetRoot.length) {
        dirs.add(cur);
        if (cur === path.dirname(cur)) break;
        cur = path.dirname(cur);
      }
      await guard.atomicWrite(dest, asset.data, { maxBytes: MAX_SOURCE_BYTES });
      written.push(dest);
    }
    for (let i = 0; i < written.length; i += 1) {
      const asset = assetSet.assets[i]!;
      const resolved = await guard.resolveReadable(written[i]!, { maxBytes: MAX_SOURCE_BYTES });
      const bytes = await fs.readFile(resolved.realPath);
      if (bytes.byteLength !== asset.bytes || sha256Hex(bytes) !== asset.sha256) {
        throw new DomainError(
          "AW_DEGRADED",
          "迁移校验失败：目标文件哈希不一致",
          "检查磁盘/权限后重试",
        );
      }
      verified += 1;
    }
  } catch (err) {
    await cleanupPartial({ guard, written, dirs, targetRoot, targetExisted });
    if (err instanceof DomainError) throw err;
    throw new DomainError(
      "AW_DEGRADED",
      "迁移复制失败，已清理本次写入内容",
      "检查目标目录权限与磁盘空间后重试",
    );
  }
  const nextSteps = [
    `在插件设置中把 storage.dataRoot 更新为 ${targetRoot}，storage.mode 设为 ${targetMode}，然后重载插件。`,
    "确认新根运行正常后再自行归档或清理旧目录；插件不会删除旧数据。",
  ];
  return {
    migrated: true,
    targetRoot,
    targetKnowledgeRoot,
    targetMode,
    files: assetSet.assets.length,
    totalBytes: assetSet.totalBytes,
    verified,
    oldRootRetained: true,
    configPatch,
    nextSteps,
  };
}
