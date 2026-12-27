/**
 * 存储运行期状态投影（纯函数）：由控制器实时配置/git 状态/缓存统计构造 StorageRuntimeStatus。
 * 边界：无 I/O、无副作用；不暴露路径/远端 URL/凭据；只读降级标志与 remote.active 判定集中于此。
 * 质量属性：FR-42、FR-45、FR-52、SEC-02、MNT-01。
 */
import type { GitRepoStatus } from "../adapters/git-repo";
import type { AnicWikiStorageConfig } from "../shared/storage-config";
import type { PackStatus } from "./pack-loader";
import type { StorageRuntimeStatus } from "./storage-controller-types";

export interface StorageStatusSnapshotInput {
  mode: "local" | "git";
  snapshotPolicy: StorageRuntimeStatus["snapshotPolicy"];
  packs: PackStatus[];
  configuredPacks: number;
  live: AnicWikiStorageConfig;
  gitStatus?: GitRepoStatus;
  cacheStats?: { entries: number; bytes: number; models: number };
  restartRequired: string[];
}

export function buildStorageStatusSnapshot(
  input: StorageStatusSnapshotInput,
): StorageRuntimeStatus & { configuredPacks: number } {
  const { mode, snapshotPolicy, packs, configuredPacks, live, gitStatus, cacheStats } = input;
  const urlConfigured = Boolean(live.git.remote.url);
  const remote = {
    enabled: live.git.remote.enabled,
    urlConfigured,
    syncMode: live.git.remote.syncMode,
    active:
      mode === "git" &&
      Boolean(gitStatus?.initialized) &&
      !gitStatus?.readOnly &&
      live.git.remote.enabled &&
      urlConfigured,
  };
  return {
    mode,
    snapshotPolicy,
    packs: packs.map((pack) => ({ ...pack })),
    configuredPacks,
    remote,
    ...(gitStatus
      ? {
          git: {
            initialized: gitStatus.initialized,
            readOnly: gitStatus.readOnly,
            branch: gitStatus.branch,
            remoteEnabled: gitStatus.remoteEnabled,
            syncMode: gitStatus.syncMode,
            lastSync: gitStatus.lastSync,
          },
        }
      : {}),
    ...(cacheStats ? { vectorCache: cacheStats } : {}),
    ...(input.restartRequired.length > 0 ? { restartRequired: input.restartRequired } : {}),
  };
}
