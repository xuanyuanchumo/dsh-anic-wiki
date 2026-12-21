/**
 * 存储路径布局（local / git 两形态）：数据根、知识根、真相层与派生层路径解析。
 * 职责：把 storage 配置与 ANIC_WIKI_HOME/DSH_HOME 解析为受守卫约束的绝对路径；校验越界与符号链接。
 * 边界：纯路径解析不创建目录；不读写知识正文；不包含凭据。
 * 失败模式：非法布局抛出带建议的 DomainError，由 runtime 记录降级并回退本地布局。
 * 质量属性：FR-42、SEC-02、COMPAT-02、REL-05。
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { DomainError } from "../contracts/errors";
import { HOME_ENV } from "../contracts/constants";
import type { AnicWikiStorageConfig, SnapshotPolicy, StorageMode } from "../shared/storage-config";
import { FileGuard } from "../stores/file-guard";

export interface RuntimePaths {
  home: string;
  dataRoot: string;
  knowledgeRoot: string;
  mode: StorageMode;
  snapshotPolicy: SnapshotPolicy;
  evidenceDir: string;
  evidenceDb: string;
  vaultDir: string;
  sourcesDir: string;
  rawDir: string;
  packsLockFile: string;
  repoManifestFile: string;
  derivedDir: string;
  vectorCacheDb: string;
  queueFile: string;
  observabilityDir: string;
  cacheDir: string;
}

function defaultDataRoot(env: NodeJS.ProcessEnv, cwd: string): string {
  const dshHome =
    env.DSH_HOME && env.DSH_HOME.trim() !== ""
      ? path.resolve(env.DSH_HOME)
      : path.join(os.homedir(), ".dsh");
  const rawHome =
    env[HOME_ENV] && env[HOME_ENV].trim() !== "" ? env[HOME_ENV] : path.join(dshHome, "anic-wiki");
  return path.resolve(cwd, rawHome);
}

export function resolvePaths(
  env: NodeJS.ProcessEnv = process.env,
  cwd = process.cwd(),
  storage?: AnicWikiStorageConfig,
): RuntimePaths {
  const dataRoot = storage?.dataRoot
    ? path.resolve(cwd, storage.dataRoot)
    : defaultDataRoot(env, cwd);
  const mode: StorageMode = storage?.mode === "git" ? "git" : "local";
  const snapshotPolicy: SnapshotPolicy =
    storage?.snapshotPolicy === "pages_only" ? "pages_only" : "portable";
  if (mode === "git") {
    const knowledgeRoot = storage?.git.localDir
      ? path.resolve(cwd, storage.git.localDir)
      : path.join(dataRoot, "knowledge");
    const derivedDir = storage?.derivedDir
      ? path.resolve(cwd, storage.derivedDir)
      : path.join(dataRoot, "derived");
    const evidenceDir = path.join(derivedDir, "evidence");
    return {
      home: dataRoot,
      dataRoot,
      knowledgeRoot,
      mode,
      snapshotPolicy,
      evidenceDir,
      evidenceDb: path.join(evidenceDir, "kb.sqlite"),
      vaultDir: path.join(knowledgeRoot, "vault"),
      sourcesDir: path.join(knowledgeRoot, "sources"),
      rawDir: path.join(knowledgeRoot, "raw"),
      packsLockFile: path.join(knowledgeRoot, "packs.lock.json"),
      repoManifestFile: path.join(knowledgeRoot, "anic-wiki-repo.json"),
      derivedDir,
      vectorCacheDb: path.join(derivedDir, "vectors.sqlite"),
      queueFile: path.join(dataRoot, "queue", "queue.json"),
      observabilityDir: path.join(dataRoot, "observability"),
      cacheDir: path.join(derivedDir, "cache"),
    };
  }
  const derivedDir = storage?.derivedDir ? path.resolve(cwd, storage.derivedDir) : dataRoot;
  const evidenceDir = path.join(derivedDir, "evidence");
  return {
    home: dataRoot,
    dataRoot,
    knowledgeRoot: dataRoot,
    mode,
    snapshotPolicy,
    evidenceDir,
    evidenceDb: path.join(evidenceDir, "kb.sqlite"),
    vaultDir: path.join(dataRoot, "vault"),
    sourcesDir: path.join(dataRoot, "sources"),
    rawDir: path.join(dataRoot, "raw"),
    packsLockFile: path.join(dataRoot, "packs.lock.json"),
    repoManifestFile: path.join(dataRoot, "anic-wiki-repo.json"),
    derivedDir,
    vectorCacheDb: path.join(derivedDir, "vectors.sqlite"),
    queueFile: path.join(dataRoot, "queue", "queue.json"),
    observabilityDir: path.join(dataRoot, "observability"),
    cacheDir: path.join(derivedDir, "cache"),
  };
}

/** 检查路径层级关系；git 模式下派生目录不得位于知识根内（避免派生库进入版本控制）。 */
export function validateStorageLayout(paths: RuntimePaths): string[] {
  const issues: string[] = [];
  if (paths.mode === "git") {
    const insideKnowledge = new FileGuard([paths.knowledgeRoot]).isInside(
      paths.derivedDir,
      paths.knowledgeRoot,
    );
    if (insideKnowledge) issues.push("storage:derived_inside_knowledge");
  }
  if (paths.dataRoot.includes("\0") || paths.knowledgeRoot.includes("\0")) {
    issues.push("storage:invalid_path");
  }
  return issues;
}

/** 逐级检查已存在祖先是否为符号链接；Windows junction 也按符号链接拒绝。 */
export async function assertNoSymlinkAncestors(target: string): Promise<void> {
  const abs = path.resolve(target);
  const parsed = path.parse(abs);
  const parts = abs.slice(parsed.root.length).split(path.sep).filter(Boolean);
  let cur = parsed.root;
  for (const part of parts) {
    cur = path.join(cur, part);
    try {
      const st = await fs.lstat(cur);
      if (st.isSymbolicLink()) {
        throw new DomainError(
          "AW_PATH_DENIED",
          "存储路径包含符号链接或联接点",
          "选择受信任的真实目录（不要使用符号链接/junction）",
        );
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      if (err instanceof DomainError) throw err;
      throw err;
    }
  }
}

/** 返回需要加入 FileGuard 的允许根（去重且为绝对路径）。 */
export function storageGuardRoots(paths: RuntimePaths, extra: string[] = []): string[] {
  return Array.from(
    new Set(
      [
        paths.dataRoot,
        paths.knowledgeRoot,
        paths.vaultDir,
        paths.derivedDir,
        paths.sourcesDir,
        paths.rawDir,
        ...extra,
      ].map((p) => path.resolve(p)),
    ),
  );
}

/** 准备存储目录：先校验无符号链接祖先，再经 FileGuard 创建允许根内目录。 */
export async function prepareStorageDirs(paths: RuntimePaths, guard: FileGuard): Promise<void> {
  for (const dir of [paths.dataRoot, paths.knowledgeRoot, paths.derivedDir, paths.vaultDir]) {
    await assertNoSymlinkAncestors(dir);
  }
  const createDirs =
    paths.mode === "git"
      ? [paths.dataRoot, paths.knowledgeRoot]
      : [paths.dataRoot, paths.knowledgeRoot, paths.vaultDir];
  for (const dir of createDirs) {
    await guard.ensureDir(dir);
  }
}
