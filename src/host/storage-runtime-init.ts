/**
 * 存储运行期基础设施初始化：布局校验/回退、FileGuard 授权根、git 仓库初始化与向量缓存挂载。
 * 边界：不创建知识包管理器与控制器；不读写 Vault 页面；不覆盖用户高版本仓库（保持只读降级）。
 * 失败模式：布局/目录/git 不可用回退本地并标 degraded；仓库协议过新保持 git 只读并拒绝知识根写入。
 * 质量属性：FR-42..FR-46、REL-05、SEC-02、COMPAT-02、OBS-02、MNT-01。
 */
import os from "node:os";
import type { AnicWikiStorageConfig } from "../shared/storage-config";
import { DomainError, asDomainError } from "../contracts/errors";
import { EmbeddingVectorLane } from "../adapters/embedding-lane";
import { GitRepository } from "../adapters/git-repo";
import { SqliteVectorCache } from "../adapters/vector-cache-sqlite";
import { FileGuard } from "../stores/file-guard";
import {
  prepareStorageDirs,
  resolvePaths,
  storageGuardRoots,
  validateStorageLayout,
} from "./storage-paths";
import { defaultDshHome, fallbackLocal } from "./storage-runtime-support";

export interface StorageInitOptions {
  env: NodeJS.ProcessEnv;
  cwd: string;
  storage: AnicWikiStorageConfig;
  vectorLane?: unknown;
  degraded: string[];
  now: () => Date;
  warn: (message: string) => void;
  remoteUrlValidator?: (url: string) => boolean;
}

export interface StorageInitResult {
  config: AnicWikiStorageConfig;
  paths: ReturnType<typeof resolvePaths>;
  guard: FileGuard;
  git?: GitRepository;
  vectorCache?: SqliteVectorCache;
}

export async function initializeStorage(options: StorageInitOptions): Promise<StorageInitResult> {
  const { env, cwd, degraded, now, warn } = options;
  let config = options.storage;
  let paths = resolvePaths(env, cwd, config);
  const layoutIssues = validateStorageLayout(paths);
  if (layoutIssues.length > 0) {
    for (const issue of layoutIssues) degraded.push(issue);
    warn("anic-wiki: 存储布局非法，已回退本地目录布局");
    config = fallbackLocal(env, cwd, config, true);
    paths = resolvePaths(env, cwd, config);
  }
  const legacyPaths = resolvePaths(env, cwd, undefined);
  const guard = new FileGuard(
    storageGuardRoots(paths, [legacyPaths.home, cwd, os.homedir(), defaultDshHome(env)]),
  );
  try {
    await prepareStorageDirs(paths, guard);
  } catch (err) {
    warn(
      `anic-wiki: 存储目录不可用，回退默认目录：${err instanceof Error ? err.message : String(err)}`,
    );
    degraded.push("storage");
    config = {
      mode: "local",
      snapshotPolicy: config.snapshotPolicy,
      git: config.git,
      packs: config.packs,
    };
    paths = resolvePaths(env, cwd, config);
    for (const root of storageGuardRoots(paths)) guard.addRoot(root);
    await prepareStorageDirs(paths, guard);
  }

  let git: GitRepository | undefined;
  if (paths.mode === "git") {
    const repo = new GitRepository({
      root: paths.knowledgeRoot,
      guard,
      branch: config.git.branch,
      autoInit: config.git.autoInit,
      snapshotPolicy: paths.snapshotPolicy,
      remote: config.git.remote,
      now,
      ...(options.remoteUrlValidator ? { remoteUrlValidator: options.remoteUrlValidator } : {}),
      warn,
    });
    try {
      await repo.init();
      git = repo;
    } catch (err) {
      const domain = asDomainError(err);
      if (domain.code === "AW_STORAGE_SCHEMA_TOO_NEW" || repo.isReadOnly) {
        // 仓库协议过新：保持 git 只读降级并保留原目录，不回退 local 另起知识根；
        // 通过 FileGuard 写拒绝根阻止任何对用户高版本仓库的写入/删除，派生层仍可正常维护。
        git = repo;
        degraded.push("AW_STORAGE_SCHEMA_TOO_NEW");
        guard.denyWritesUnder(
          paths.knowledgeRoot,
          () =>
            new DomainError(
              "AW_STORAGE_SCHEMA_TOO_NEW",
              "仓库协议版本高于当前插件支持，已进入只读降级",
              "升级插件后再写入；当前仓库与数据保持原样",
            ),
        );
        warn(`anic-wiki: 仓库协议版本过新，保持只读降级：${domain.message}`);
      } else {
        degraded.push(
          domain.code === "AW_STORAGE_GIT_UNAVAILABLE" ? "git_unavailable" : domain.code,
        );
        warn(`anic-wiki: git 知识根不可用，回退本地目录：${domain.message}`);
        config = fallbackLocal(env, cwd, config, true, true);
        paths = resolvePaths(env, cwd, config);
        for (const root of storageGuardRoots(paths)) guard.addRoot(root);
        await prepareStorageDirs(paths, guard);
      }
    }
  }

  let vectorCache: SqliteVectorCache | undefined;
  if (options.vectorLane instanceof EmbeddingVectorLane) {
    const cache = new SqliteVectorCache(paths.vectorCacheDb);
    try {
      await cache.open();
      options.vectorLane.attachPersistence(cache);
      vectorCache = cache;
    } catch (err) {
      degraded.push("vector_cache");
      warn(`anic-wiki: 向量缓存不可用，仅使用内存缓存：${asDomainError(err).message}`);
      cache.close();
    }
  }
  return { config, paths, guard, ...(git ? { git } : {}), ...(vectorCache ? { vectorCache } : {}) };
}
