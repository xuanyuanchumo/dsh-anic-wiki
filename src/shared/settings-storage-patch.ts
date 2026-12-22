/**
 * 设置页存储/Git 子 patch 校验与安全投影（L0）。
 * 职责：与 Client 表单共用边界：只接受安全可写字段、GitHub 无凭据 URL 与受限重试参数；不暴露文件系统路径。
 * 边界：纯函数；不访问宿主/文件系统；不保存凭据；由 validateSettingsPatch 整体白名单通过后调用。
 * 失败模式：非法输入返回 { ok:false, reason }，不抛异常。
 * 质量属性：FR-51、SEC-02/03、COMPAT-02、MNT-01。
 */
import type { StorageSettingsDto, StorageSettingsPatchDto } from "./dto";
import {
  DEFAULT_STORAGE_CONFIG,
  isValidStorageRetryBackoffMs,
  isValidStorageRetryMax,
  normalizeGitHubRepoUrl,
  normalizeStorageBranch,
  type AnicWikiStorageConfig,
} from "./storage-config";

export interface StoragePatchContext {
  /** 当前生效存储配置；用于校验“仅启用远端但未提供 URL”等跨字段约束。 */
  current?: AnicWikiStorageConfig;
}

export type StoragePatchResult =
  | { ok: true; value: StorageSettingsPatchDto; fields: number }
  | { ok: false; reason: string };

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function ownKeysWithin(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(obj).every((key) => allowed.includes(key));
}

/** 把完整存储配置投影为设置页安全的可序列化子集（不含路径原文与知识包内容）。 */
export function projectStorageSettings(storage: AnicWikiStorageConfig): StorageSettingsDto {
  return {
    mode: storage.mode,
    snapshotPolicy: storage.snapshotPolicy,
    git: {
      branch: storage.git.branch,
      autoInit: storage.git.autoInit,
      commitStrategy: storage.git.commitStrategy,
      remote: {
        enabled: storage.git.remote.enabled,
        url: storage.git.remote.url,
        syncMode: storage.git.remote.syncMode,
        retry: {
          max: storage.git.remote.retry.max,
          backoffMs: storage.git.remote.retry.backoffMs,
        },
      },
    },
    packsCount: storage.packs.length,
    pathsCustomized: Boolean(storage.dataRoot || storage.derivedDir || storage.git.localDir),
  };
}

function validateRemote(
  raw: unknown,
  outRemote: NonNullable<NonNullable<StorageSettingsPatchDto["git"]>["remote"]>,
): { ok: true; fields: number } | { ok: false; reason: string } {
  if (!isObj(raw) || !ownKeysWithin(raw, ["enabled", "url", "syncMode", "retry"])) {
    return { ok: false, reason: "invalid_storage_remote" };
  }
  let fields = 0;
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== "boolean")
      return { ok: false, reason: "invalid_storage_remote_enabled" };
    outRemote.enabled = raw.enabled;
    fields += 1;
  }
  if (raw.url !== undefined) {
    if (typeof raw.url !== "string") return { ok: false, reason: "invalid_storage_remote_url" };
    const trimmed = raw.url.trim();
    if (trimmed === "") {
      outRemote.url = "";
    } else {
      const normalized = normalizeGitHubRepoUrl(trimmed);
      if (!normalized) return { ok: false, reason: "invalid_storage_remote_url" };
      outRemote.url = normalized;
    }
    fields += 1;
  }
  if (raw.syncMode !== undefined) {
    if (
      raw.syncMode !== "manual" &&
      raw.syncMode !== "onStartup" &&
      raw.syncMode !== "afterCommit"
    ) {
      return { ok: false, reason: "invalid_storage_sync_mode" };
    }
    outRemote.syncMode = raw.syncMode;
    fields += 1;
  }
  if (raw.retry !== undefined) {
    if (!isObj(raw.retry) || !ownKeysWithin(raw.retry, ["max", "backoffMs"])) {
      return { ok: false, reason: "invalid_storage_retry" };
    }
    const retryOut: { max?: number; backoffMs?: number } = {};
    if (raw.retry.max !== undefined) {
      if (!isValidStorageRetryMax(raw.retry.max))
        return { ok: false, reason: "invalid_storage_retry" };
      retryOut.max = raw.retry.max;
    }
    if (raw.retry.backoffMs !== undefined) {
      if (!isValidStorageRetryBackoffMs(raw.retry.backoffMs)) {
        return { ok: false, reason: "invalid_storage_retry" };
      }
      retryOut.backoffMs = Math.floor(raw.retry.backoffMs);
    }
    if (Object.keys(retryOut).length === 0) return { ok: false, reason: "invalid_storage_retry" };
    outRemote.retry = retryOut;
    fields += Object.keys(retryOut).length;
  }
  if (fields === 0) return { ok: false, reason: "invalid_storage_remote" };
  return { ok: true, fields };
}

/**
 * 校验 storage 子 patch：字段白名单、枚举/分支/URL/重试范围，并核对合并后的远端启用与 URL 一致性。
 * 结构性字段（路径、autoInit、packs）不在此 patch 范围，继续由配置文件/宿主系统设置维护。
 */
export function validateStorageSettingsPatch(
  raw: unknown,
  context: StoragePatchContext = {},
): StoragePatchResult {
  if (!isObj(raw) || !ownKeysWithin(raw, ["mode", "snapshotPolicy", "git"])) {
    return { ok: false, reason: "invalid_storage" };
  }
  const out: StorageSettingsPatchDto = {};
  let fields = 0;
  if (raw.mode !== undefined) {
    if (raw.mode !== "local" && raw.mode !== "git")
      return { ok: false, reason: "invalid_storage_mode" };
    out.mode = raw.mode;
    fields += 1;
  }
  if (raw.snapshotPolicy !== undefined) {
    if (raw.snapshotPolicy !== "portable" && raw.snapshotPolicy !== "pages_only") {
      return { ok: false, reason: "invalid_storage_snapshot_policy" };
    }
    out.snapshotPolicy = raw.snapshotPolicy;
    fields += 1;
  }
  if (raw.git !== undefined) {
    if (!isObj(raw.git) || !ownKeysWithin(raw.git, ["branch", "commitStrategy", "remote"])) {
      return { ok: false, reason: "invalid_storage_git" };
    }
    const gitOut: NonNullable<StorageSettingsPatchDto["git"]> = {};
    let gitFields = 0;
    if (raw.git.branch !== undefined) {
      const branch = normalizeStorageBranch(raw.git.branch);
      if (!branch) return { ok: false, reason: "invalid_storage_branch" };
      gitOut.branch = branch;
      gitFields += 1;
    }
    if (raw.git.commitStrategy !== undefined) {
      if (raw.git.commitStrategy !== "onApproval" && raw.git.commitStrategy !== "manual") {
        return { ok: false, reason: "invalid_storage_commit_strategy" };
      }
      gitOut.commitStrategy = raw.git.commitStrategy;
      gitFields += 1;
    }
    if (raw.git.remote !== undefined) {
      const remoteOut: NonNullable<NonNullable<StorageSettingsPatchDto["git"]>["remote"]> = {};
      const parsed = validateRemote(raw.git.remote, remoteOut);
      if (!parsed.ok) return parsed;
      gitOut.remote = remoteOut;
      gitFields += parsed.fields;
    }
    if (gitFields === 0) return { ok: false, reason: "invalid_storage_git" };
    out.git = gitOut;
    fields += gitFields;
  }
  if (fields === 0) return { ok: false, reason: "invalid_storage" };

  const current = context.current ?? DEFAULT_STORAGE_CONFIG;
  const rawUrl = out.git?.remote?.url;
  const effectiveUrl = rawUrl !== undefined ? rawUrl : current.git.remote.url;
  const effectiveEnabled = out.git?.remote?.enabled ?? current.git.remote.enabled;
  if (effectiveEnabled && (!effectiveUrl || !normalizeGitHubRepoUrl(effectiveUrl))) {
    return { ok: false, reason: "invalid_storage_remote_url" };
  }
  return { ok: true, value: out, fields };
}
