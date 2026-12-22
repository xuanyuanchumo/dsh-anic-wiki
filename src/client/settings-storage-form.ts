/**
 * 设置页「存储与私有仓库」表单模型：草稿投影、字段校验与最小差异 patch（纯函数）。
 * 边界：不访问 DOM/网络/React；与 shared/settings-storage-patch 同边界；不回显/保存凭据与文件系统路径。
 * 质量属性：FR-51、FR-52、SEC-02/03、MNT-01。
 */
import type { StorageSettingsDto, StorageSettingsPatchDto } from "../shared/dto";
import {
  DEFAULT_STORAGE_CONFIG,
  isValidStorageRetryBackoffMs,
  isValidStorageRetryMax,
  normalizeGitHubRepoUrl,
  normalizeStorageBranch,
  type AnicWikiStorageConfig,
  type CommitStrategy,
  type SnapshotPolicy,
  type StorageMode,
  type SyncMode,
} from "../shared/storage-config";

export interface StorageDraft {
  mode: StorageMode;
  snapshotPolicy: SnapshotPolicy;
  gitBranch: string;
  gitCommitStrategy: CommitStrategy;
  remoteEnabled: boolean;
  remoteUrl: string;
  remoteSyncMode: SyncMode;
  remoteRetryMax: number;
  remoteRetryBackoffMs: number;
}

export type StorageDraftPatchResult =
  | { ok: true; patch?: StorageSettingsPatchDto }
  | { ok: false; reason: string };

function toDraft(s: StorageSettingsDto | AnicWikiStorageConfig): StorageDraft {
  const git = s.git;
  const remote = git.remote;
  return {
    mode: s.mode,
    snapshotPolicy: s.snapshotPolicy,
    gitBranch: git.branch,
    gitCommitStrategy: git.commitStrategy,
    remoteEnabled: remote.enabled,
    remoteUrl: remote.url,
    remoteSyncMode: remote.syncMode,
    remoteRetryMax: remote.retry.max,
    remoteRetryBackoffMs: remote.retry.backoffMs,
  };
}

/** 从设置 DTO 的 storage 投影构造草稿；旧 Host 缺 storage 时回默认值。 */
export function storageDraftFromConfig(storage: StorageSettingsDto | undefined): StorageDraft {
  return toDraft(storage ?? DEFAULT_STORAGE_CONFIG);
}

/** 校验草稿并计算最小差异 patch；无差异时 patch 省略。 */
export function buildStorageSettingsPatch(
  draft: StorageDraft,
  cfg: StorageSettingsDto,
): StorageDraftPatchResult {
  const branch = normalizeStorageBranch(draft.gitBranch);
  if (!branch) return { ok: false, reason: "Git 分支名格式无效" };
  if (!isValidStorageRetryMax(draft.remoteRetryMax)) {
    return { ok: false, reason: "重试次数需为 0–10 的整数" };
  }
  if (!isValidStorageRetryBackoffMs(draft.remoteRetryBackoffMs)) {
    return { ok: false, reason: "重试退避需为 100–60000 毫秒" };
  }
  const retry = {
    max: draft.remoteRetryMax,
    backoffMs: Math.floor(draft.remoteRetryBackoffMs),
  };
  let url = "";
  const rawUrl = draft.remoteUrl.trim();
  if (rawUrl) {
    const parsed = normalizeGitHubRepoUrl(rawUrl);
    if (!parsed) return { ok: false, reason: "仓库地址仅支持无凭据 GitHub HTTPS/SSH" };
    url = parsed;
  }
  if (draft.remoteEnabled && !url) {
    return { ok: false, reason: "启用私有仓库同步前请填写有效的 GitHub 仓库地址" };
  }

  const patch: StorageSettingsPatchDto = {};
  if (draft.mode !== cfg.mode) patch.mode = draft.mode;
  if (draft.snapshotPolicy !== cfg.snapshotPolicy) patch.snapshotPolicy = draft.snapshotPolicy;
  const git: NonNullable<StorageSettingsPatchDto["git"]> = {};
  const curRemote = cfg.git.remote;
  if (branch !== cfg.git.branch) git.branch = branch;
  if (draft.gitCommitStrategy !== cfg.git.commitStrategy) {
    git.commitStrategy = draft.gitCommitStrategy;
  }
  const remote: NonNullable<typeof git.remote> = {};
  if (draft.remoteEnabled !== curRemote.enabled) remote.enabled = draft.remoteEnabled;
  if (url !== curRemote.url) remote.url = url;
  if (draft.remoteSyncMode !== curRemote.syncMode) remote.syncMode = draft.remoteSyncMode;
  const retryOut: { max?: number; backoffMs?: number } = {};
  if (retry.max !== curRemote.retry.max) retryOut.max = retry.max;
  if (retry.backoffMs !== curRemote.retry.backoffMs) retryOut.backoffMs = retry.backoffMs;
  if (Object.keys(retryOut).length > 0) remote.retry = retryOut;
  if (Object.keys(remote).length > 0) git.remote = remote;
  if (Object.keys(git).length > 0) patch.git = git;
  return Object.keys(patch).length === 0 ? { ok: true } : { ok: true, patch };
}
