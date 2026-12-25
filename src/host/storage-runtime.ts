/**
 * 存储运行期控制器：布局/守卫初始化、本地 git、知识包导入、快照重建、向量缓存与同步状态。
 * 职责：将存储配置落地为可释放的运行期能力；对可选 git/远端/向量缓存故障 fail-soft 降级。
 * 边界：不改写 Vault 治理通道；不保存凭据；不删除用户数据；不阻塞激活期同步。
 * 失败模式：布局非法/目录不可用/git 不可用回退本地并标 degraded；仓库协议版本过新保持 git 只读降级
 *           （不回退本地、不覆盖用户数据）；单包/同步失败仅记录状态。
 * 质量属性：FR-42..FR-46、REL-05、SEC-02、COMPAT-02、OBS-02。
 */
import type { AnicWikiStorageConfig } from "../shared/storage-config";
import type { ActivityEvent } from "../contracts/events";
import type { ImportService } from "../engines/import-service";
import type { LexicalIndex } from "../contracts/ports";
import { DomainError, asDomainError, type ErrorCode } from "../contracts/errors";
import type { GitSyncResult } from "../adapters/git-repo";
import type { HostLogger } from "./ctx-get";
import { createStorageBackup } from "./storage-backup";
import { migrateStorage } from "./storage-migrate";
import { buildStorageHealth } from "./storage-health-runtime";
import { rebuildIndexFromSnapshots, type SnapshotRebuildStats } from "./snapshot-store";
import { reconcileAfterSync } from "./sync-reconcile";
import { diffStorageRestartFields, resolveLiveStorage } from "./storage-live-config";
import { applySyncOutcome } from "./storage-runtime-support";
import { initializeStorage } from "./storage-runtime-init";
import { createStoragePackManager } from "./storage-pack-manager";
import { buildStorageStatusSnapshot } from "./storage-runtime-status";
import type { StorageController } from "./storage-controller-types";

export type { StorageController, StorageRuntimeStatus } from "./storage-controller-types";

export interface StorageRuntimeOptions {
  env: NodeJS.ProcessEnv;
  cwd: string;
  storage: AnicWikiStorageConfig;
  vectorLane?: unknown;
  degraded: string[];
  logger?: HostLogger;
  now: () => Date;
  emit: (event: ActivityEvent) => void;
  /** 测试可注入远端 URL 策略（例如本地 bare repo）；生产缺省仅允许 GitHub。 */
  remoteUrlValidator?: (url: string) => boolean;
  /** 实时读取最新存储配置（volatile 热更新）；缺省沿用启动配置。 */
  getLiveStorage?: () => AnicWikiStorageConfig;
  warn?: (message: string) => void;
}

export async function createStorageRuntime(
  options: StorageRuntimeOptions,
): Promise<StorageController> {
  const { cwd, degraded, now, emit } = options;
  const requestedStorage = options.storage;
  const warn = options.warn ?? ((message: string) => options.logger?.warn?.(message));
  const { config, paths, guard, git, vectorCache } = await initializeStorage({
    env: options.env,
    cwd: options.cwd,
    storage: options.storage,
    degraded,
    now,
    warn,
    ...(options.vectorLane !== undefined ? { vectorLane: options.vectorLane } : {}),
    ...(options.remoteUrlValidator ? { remoteUrlValidator: options.remoteUrlValidator } : {}),
  });

  const dynamic = new Set<string>();
  let importer: ImportService | undefined;
  let index: LexicalIndex | undefined;
  let disposed = false;
  let runningSync: Promise<GitSyncResult> | null = null;
  const snapshotPolicy = paths.snapshotPolicy;
  const activeConfig = config;

  const setDynamic = (key: string, on: boolean): void => {
    if (on) dynamic.add(key);
    else dynamic.delete(key);
  };
  const packManager = createStoragePackManager({
    guard,
    cwd,
    packsLockFile: paths.packsLockFile,
    cacheDir: paths.cacheDir,
    getPacks: () => activeConfig.packs,
    getImporter: () => importer,
    getIndex: () => index,
    now,
    warn,
    setDynamic,
    getDynamic: () => Array.from(dynamic),
  });

  let liveConfig = requestedStorage;
  const refreshLive = (): AnicWikiStorageConfig => {
    liveConfig = resolveLiveStorage(options.getLiveStorage, liveConfig);
    if (git?.reconfigure({ remote: liveConfig.git.remote })) {
      for (const key of ["sync_conflict", "sync_auth", "sync_network", "storage_repo_conflict"]) {
        setDynamic(key, false);
      }
    }
    return liveConfig;
  };
  const pendingRestart = (): string[] => {
    refreshLive();
    return diffStorageRestartFields(requestedStorage, liveConfig);
  };

  const sync = async (): Promise<GitSyncResult> => {
    if (!git) return { status: "disabled" };
    if (disposed) return { status: "degraded", reason: "disposed", code: "AW_DEGRADED" };
    refreshLive();
    if (runningSync) return runningSync;
    runningSync = (async (): Promise<GitSyncResult> => {
      const result = await git.sync();
      applySyncOutcome(result, setDynamic, emit, now);
      // 远端拉取可能新增、更新或删除 raw/sources，必须对账刷新证据索引（FR-60）。
      try {
        await reconcileAfterSync(result, rebuild);
      } catch (err) {
        setDynamic("snapshot_rebuild", true);
        warn(`anic-wiki: 同步后索引对账失败：${asDomainError(err).message}`);
      }
      return result;
    })();
    try {
      return await runningSync;
    } finally {
      runningSync = null;
    }
  };

  const rebuild = async (): Promise<SnapshotRebuildStats> => {
    if (!importer || !index) {
      throw new DomainError("AW_DEGRADED", "导入服务/索引尚未初始化", "稍后重试");
    }
    const stats = await rebuildIndexFromSnapshots({
      importer,
      index,
      guard,
      paths,
      warn,
      isPackEnabled: (packId) => packManager.isPackEnabled(packId),
    });
    setDynamic("stale_source", stats.stale > 0);
    setDynamic("snapshot_rebuild", stats.failed > 0);
    return stats;
  };

  const controller: StorageController = {
    paths,
    guard,
    bind(io) {
      importer = io.importer;
      index = io.index;
    },
    async runStartupKnowledgeTasks() {
      if (!importer || !index) return;
      try {
        const count = await index.documentCount();
        if (count === 0) await rebuild();
        else {
          /* 仅轻量校验：索引已存在时不启动全量哈希 */
        }
      } catch (err) {
        degraded.push("snapshot_rebuild");
        warn(`anic-wiki: 快照重建检查失败：${asDomainError(err).message}`);
      }
      if (!git?.isReadOnly) {
        try {
          await packManager.importPacks();
        } catch (err) {
          setDynamic("knowledge_pack", true);
          warn(`anic-wiki: 知识包导入失败：${asDomainError(err).message}`);
        }
        const live = refreshLive();
        if (git && live.git.remote.enabled && live.git.remote.syncMode === "onStartup") {
          void sync().catch(() => undefined);
        }
      } else {
        refreshLive();
      }
    },
    async importPacks() {
      if (git?.isReadOnly) {
        throw new DomainError(
          "AW_STORAGE_SCHEMA_TOO_NEW",
          "仓库协议版本高于当前插件支持，只读降级期间不能导入知识包",
          "升级插件后再导入",
        );
      }
      return packManager.importPacks();
    },
    packsSnapshot: () => packManager.snapshot(),
    async managePack(action, packId) {
      if (git?.isReadOnly) {
        throw new DomainError(
          "AW_STORAGE_SCHEMA_TOO_NEW",
          "仓库协议版本高于当前插件支持，只读降级期间不能启用/停用知识包",
          "升级插件后再修改知识包状态",
        );
      }
      return packManager.manage(action, packId);
    },
    rebuild,
    async commit(message?: string) {
      if (!git) {
        throw new DomainError(
          "AW_STORAGE_REPO_CONFLICT",
          "当前不是 git 存储模式",
          "启用 storage.mode=git 并重载插件后再提交",
        );
      }
      const result = await git.commitManaged(message ?? "anic-wiki: manual update");
      const live = refreshLive();
      if (
        result.committed &&
        live.git.remote.enabled &&
        live.git.remote.syncMode === "afterCommit"
      ) {
        void sync().catch(() => undefined);
      }
      return result;
    },
    sync,
    async onProposalCommitted(proposal) {
      const live = refreshLive();
      if (!git || git.isReadOnly || live.git.commitStrategy !== "onApproval") return;
      try {
        const result = await git.commitManaged(
          `anic-wiki: ${proposal.patch.operation} ${proposal.targetPageId}`,
        );
        setDynamic("git_commit", false);
        if (
          result.committed &&
          live.git.remote.enabled &&
          live.git.remote.syncMode === "afterCommit"
        ) {
          void sync().catch(() => undefined);
        }
      } catch (err) {
        setDynamic("git_commit", true);
        const code = err instanceof DomainError ? err.code : "AW_DEGRADED";
        throw err instanceof DomainError
          ? err
          : new DomainError(code as ErrorCode, "受管 git 提交失败", "检查仓库状态并手动提交/同步");
      }
    },
    async status() {
      const restartRequired = pendingRestart();
      const live = refreshLive();
      const gitStatus = git ? await git.status() : undefined;
      const cacheStats = vectorCache ? await vectorCache.stats() : undefined;
      return buildStorageStatusSnapshot({
        mode: paths.mode === "git" && git ? "git" : "local",
        snapshotPolicy,
        packs: packManager.lastPacks(),
        configuredPacks: live.packs.length,
        live,
        ...(gitStatus ? { gitStatus } : {}),
        ...(cacheStats ? { cacheStats } : {}),
        restartRequired,
      });
    },
    backup() {
      return createStorageBackup({
        paths,
        guard,
        now,
        mode: paths.mode === "git" && git ? "git" : "local",
        snapshotPolicy,
      });
    },
    migrate(request) {
      return migrateStorage({ paths, guard, cwd, request });
    },
    async health() {
      refreshLive();
      const gitStatus = git ? await git.status() : undefined;
      return buildStorageHealth({
        paths,
        guard,
        mode: paths.mode === "git" && git ? "git" : "local",
        snapshotPolicy,
        packs: packManager.lastPacks(),
        ...(gitStatus ? { gitStatus } : {}),
      });
    },
    pendingRestart,
    degraded() {
      return Array.from(dynamic);
    },
    dispose() {
      disposed = true;
      git?.markDisposed();
      vectorCache?.close();
    },
  };
  return controller;
}
