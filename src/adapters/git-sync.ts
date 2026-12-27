/**
 * git 远端同步状态机：仅快进/有限变基，冲突立即中止，绝不 force push。
 * 职责：探测远端、比较 origin、计算 ahead/behind 并返回结构化同步结果。
 * 边界：不写凭据、不自动解决冲突、不修改远端 URL 以外的配置。
 * 失败模式：网络/认证/冲突/脏工作区分类型返回 degraded/conflict/blocked，不抛出覆盖本地提交。
 * 质量属性：FR-45、REL-05、SEC-02、COMPAT-02。
 */
import path from "node:path";
import { canonicalGitHubRepoUrl, normalizeGitHubRepoUrl } from "../shared/storage-config";
import type { AnicWikiGitRemoteConfig } from "../shared/storage-config";
import type { ErrorCode } from "../contracts/errors";
import type { GitRunResult } from "./git-cli";
import { probeGitHubVisibility, type RemoteVisibility } from "./git-visibility";

export interface GitSyncResult {
  status: "disabled" | "idle" | "pushed" | "pulled" | "conflict" | "degraded" | "blocked";
  reason?: string;
  code?: ErrorCode;
  ahead?: number;
  behind?: number;
  attempts?: number;
  /** 冲突文件数（仅 status=conflict 且可枚举时出现；不泄露绝对路径）。 */
  conflictCount?: number;
  /** 冲突文件的仓库相对路径（最多 10 条，已净化；用于多设备并发写冲突时定位与人工解决）。 */
  conflicts?: string[];
}

/** 冲突路径上限：只回传可定位的相对路径片段，避免状态载荷膨胀。 */
export const MAX_CONFLICT_PATHS = 10;

function hasControlChar(line: string): boolean {
  for (let i = 0; i < line.length; i += 1) {
    const code = line.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * 净化 `git diff --name-only --diff-filter=U` 输出：仅保留仓库相对路径（无绝对路径/盘符/`..`/控制字符），
 * 去重保序并截断到上限。纯函数，供单测直接调用。
 */
export function sanitizeConflictPaths(stdout: string, limit = MAX_CONFLICT_PATHS): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.length > 240) continue;
    if (hasControlChar(line)) continue;
    if (line.startsWith("/") || line.startsWith("\\") || /^[a-zA-Z]:/.test(line)) continue;
    const parts = line.split(/[\\/]/);
    if (parts.some((p) => p === "" || p === "." || p === "..")) continue;
    if (seen.has(line)) continue;
    seen.add(line);
    out.push(line);
    if (out.length >= limit) break;
  }
  return out;
}

async function conflictPaths(
  git: GitSyncContext["git"],
): Promise<{ conflicts?: string[]; conflictCount?: number }> {
  const res = await git(["diff", "--name-only", "--diff-filter=U"], 10_000);
  if (!res.ok) return {};
  const conflicts = sanitizeConflictPaths(res.stdout);
  return conflicts.length > 0 ? { conflicts, conflictCount: conflicts.length } : {};
}

export interface GitSyncContext {
  git: (args: readonly string[], timeoutMs?: number) => Promise<GitRunResult>;
  root: string;
  branch: string;
  remote: AnicWikiGitRemoteConfig;
  remoteUrlValidator?: (url: string) => boolean;
  /** 可注入的仓库可见性探测（测试用）；缺省使用无凭据 git ls-remote 探测 GitHub 仓库是否公开。 */
  remoteVisibilityProbe?: (url: string) => Promise<RemoteVisibility>;
  ensureWritable: () => Promise<void>;
  exists: (p: string) => Promise<boolean>;
}

export function classifyAuth(text: string): boolean {
  return /authentication failed|could not read username|permission denied|access denied|repository not found|401|403|host key verification failed/i.test(
    text,
  );
}

export function classifyNetwork(text: string): boolean {
  return /could not resolve host|unable to access|connection refused|connection timed out|operation timed out|network is unreachable|temporary failure|failed to connect|proxy/i.test(
    text,
  );
}

export function classifySyncFailure(text: string, timedOut: boolean): GitSyncResult {
  if (classifyAuth(text)) {
    return { status: "degraded", reason: "auth", code: "AW_STORAGE_SYNC_AUTH" };
  }
  if (timedOut || classifyNetwork(text)) {
    return { status: "degraded", reason: "network", code: "AW_STORAGE_SYNC_NETWORK" };
  }
  if (/non-fast-forward|rejected|fetch first|diverging branches/i.test(text)) {
    return { status: "conflict", reason: "sync_conflict", code: "AW_STORAGE_SYNC_CONFLICT" };
  }
  return { status: "degraded", reason: "git_failed", code: "AW_DEGRADED" };
}

function remoteAllowed(url: string, validator?: (url: string) => boolean): boolean {
  if (validator) return validator(url);
  return normalizeGitHubRepoUrl(url) !== undefined;
}

function originMatches(
  originUrl: string,
  remoteUrl: string,
  validator?: (url: string) => boolean,
): boolean {
  if (validator) return originUrl.trim() === remoteUrl.trim();
  const current = canonicalGitHubRepoUrl(originUrl);
  const configured = canonicalGitHubRepoUrl(remoteUrl);
  return Boolean(current && configured && current === configured);
}

export async function runGitSyncOnce(ctx: GitSyncContext): Promise<GitSyncResult> {
  const {
    git,
    root,
    branch,
    remote,
    remoteUrlValidator,
    remoteVisibilityProbe,
    ensureWritable,
    exists,
  } = ctx;
  if (!remote.enabled) return { status: "disabled" };
  if (!remote.url || !remoteAllowed(remote.url, remoteUrlValidator)) {
    return { status: "blocked", reason: "remote_url_denied", code: "AW_PACK_SOURCE_DENIED" };
  }
  await ensureWritable();
  if (await exists(path.join(root, ".git", "index.lock"))) {
    return { status: "degraded", reason: "index_lock", code: "AW_STORAGE_REPO_CONFLICT" };
  }
  // 私有仓库约定：公开仓库拒绝同步且不写入 origin；探测未知时不阻断，继续按原网络/认证分类处理。
  const probe = remoteVisibilityProbe ?? ((url: string) => probeGitHubVisibility(url, git));
  let visibility: RemoteVisibility = "unknown";
  try {
    visibility = await probe(remote.url);
  } catch {
    visibility = "unknown";
  }
  if (visibility === "public") {
    return { status: "blocked", reason: "public_remote", code: "AW_STORAGE_REMOTE_PUBLIC" };
  }
  const originRes = await git(["remote", "get-url", "origin"], 5000);
  if (!originRes.ok) {
    const addRes = await git(["remote", "add", "origin", remote.url], 5000);
    if (!addRes.ok) {
      return { status: "blocked", reason: "origin_unavailable", code: "AW_STORAGE_REPO_CONFLICT" };
    }
  } else if (!originMatches(originRes.stdout, remote.url, remoteUrlValidator)) {
    return { status: "blocked", reason: "origin_mismatch", code: "AW_STORAGE_REPO_CONFLICT" };
  }
  const status = await git(["status", "--porcelain", "--untracked-files=no"], 5000);
  if (!status.ok) {
    return { status: "degraded", reason: "status_failed", code: "AW_DEGRADED" };
  }
  if (status.stdout.trim().length > 0) {
    return { status: "degraded", reason: "dirty_worktree", code: "AW_STORAGE_SYNC_CONFLICT" };
  }
  const lsRemote = await git(["ls-remote", "--heads", "origin", branch], 30_000);
  if (!lsRemote.ok) {
    const text = `${lsRemote.stderr} ${lsRemote.stdout}`;
    if (lsRemote.timedOut || classifyNetwork(text)) {
      return { status: "degraded", reason: "network", code: "AW_STORAGE_SYNC_NETWORK" };
    }
    if (classifyAuth(text)) {
      return { status: "degraded", reason: "auth", code: "AW_STORAGE_SYNC_AUTH" };
    }
    return { status: "degraded", reason: "remote_probe_failed", code: "AW_STORAGE_SYNC_NETWORK" };
  }
  if (lsRemote.stdout.trim().length === 0) {
    const pushEmpty = await git(["push", "-u", "origin", `HEAD:${branch}`], 60_000);
    if (!pushEmpty.ok) {
      return classifySyncFailure(`${pushEmpty.stderr} ${pushEmpty.stdout}`, pushEmpty.timedOut);
    }
    return { status: "pushed", ahead: 0, behind: 0 };
  }
  const fetchRes = await git(["fetch", "origin", branch], 60_000);
  if (!fetchRes.ok) {
    return classifySyncFailure(`${fetchRes.stderr} ${fetchRes.stdout}`, fetchRes.timedOut);
  }
  const counts = await git(
    ["rev-list", "--left-right", "--count", `HEAD...origin/${branch}`],
    10_000,
  );
  if (!counts.ok) {
    return { status: "degraded", reason: "divergence_check_failed", code: "AW_DEGRADED" };
  }
  const [aheadRaw, behindRaw] = counts.stdout.split(/\s+/);
  const ahead = Number.parseInt(aheadRaw ?? "0", 10);
  const behind = Number.parseInt(behindRaw ?? "0", 10);
  if (!Number.isFinite(ahead) || !Number.isFinite(behind)) {
    return { status: "degraded", reason: "divergence_parse", code: "AW_DEGRADED" };
  }
  if (ahead === 0 && behind === 0) return { status: "idle", ahead: 0, behind: 0 };
  if (ahead === 0 && behind > 0) {
    const merge = await git(["merge", "--ff-only", `origin/${branch}`], 30_000);
    if (!merge.ok) {
      const detail = await conflictPaths(git);
      return {
        status: "conflict",
        reason: "sync_conflict",
        code: "AW_STORAGE_SYNC_CONFLICT",
        ahead,
        behind,
        ...detail,
      };
    }
    return { status: "pulled", ahead: 0, behind: 0 };
  }
  if (ahead > 0 && behind === 0) {
    const push = await git(["push", "origin", `HEAD:${branch}`], 60_000);
    if (!push.ok) return classifySyncFailure(`${push.stderr} ${push.stdout}`, push.timedOut);
    return { status: "pushed", ahead: 0, behind: 0 };
  }
  const rebase = await git(
    [
      "-c",
      "user.name=anic-wiki",
      "-c",
      "user.email=anic-wiki@localhost",
      "rebase",
      `origin/${branch}`,
    ],
    60_000,
  );
  if (!rebase.ok) {
    // 先记录未合并路径再中止变基（abort 会清空 unmerged 索引）；中止失败时要求人工恢复，
    // 不尝试强推、不提交合并结果、不覆盖本地提交。
    const detail = await conflictPaths(git);
    const abort = await git(["rebase", "--abort"], 10_000);
    return {
      status: "conflict",
      reason: abort.ok ? "sync_conflict" : "sync_conflict_recovery_required",
      code: "AW_STORAGE_SYNC_CONFLICT",
      ahead,
      behind,
      ...detail,
    };
  }
  const push = await git(["push", "origin", `HEAD:${branch}`], 60_000);
  if (!push.ok) return classifySyncFailure(`${push.stderr} ${push.stdout}`, push.timedOut);
  return { status: "pushed", ahead: 0, behind: 0 };
}
