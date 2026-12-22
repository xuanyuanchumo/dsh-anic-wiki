/**
 * GitHub 私有仓库可见性探测（L2 适配器辅助）：同步前无凭据检查目标仓库是否公开，避免知识误推送到公开仓库。
 * 边界：只调用受控 git ls-remote；禁用凭据助手与交互提示；仅解析 GitHub 仓库 URL；不读凭据、不写仓库。
 * 失败模式：公开返回 public；认证/不存在返回 non_public；网络/超时/未知返回 unknown，不阻断原同步分类。
 * 质量属性：FR-53、SEC-02/03、REL-05、COMPAT-02。
 */
import { normalizeGitHubRepoUrl } from "../shared/storage-config";
import type { GitRunResult } from "./git-cli";

export type RemoteVisibility = "public" | "non_public" | "unknown";

/** 由 GitHub HTTPS/SSH 仓库地址派生无凭据 HTTPS 探测地址；非 GitHub 地址返回 undefined。 */
export function gitHubHttpsProbeUrl(remoteUrl: string): string | undefined {
  const normalized = normalizeGitHubRepoUrl(remoteUrl);
  if (!normalized) return undefined;
  const ssh = /^git@github\.com:(.+)$/.exec(normalized);
  if (ssh) return `https://github.com/${ssh[1]}`;
  return normalized.startsWith("https://github.com/") ? normalized : undefined;
}

const NETWORK_RE =
  /could not resolve host|unable to access|connection|timed out|timeout|network|proxy|temporary failure|5\d\d/i;
const AUTH_RE =
  /authentication failed|could not read username|permission denied|access denied|repository not found|401|403|could not read from remote/i;

/**
 * 无凭据探测仓库可见性：公开仓库 `ls-remote` 成功（空仓库也成功）返回 public；
 * 认证失败/不存在返回 non_public；超时/网络/未知不阻断，交由后续同步网络分类处理。
 */
export async function probeGitHubVisibility(
  remoteUrl: string,
  git: (args: readonly string[], timeoutMs?: number) => Promise<GitRunResult>,
): Promise<RemoteVisibility> {
  const probeUrl = gitHubHttpsProbeUrl(remoteUrl);
  if (!probeUrl) return "non_public";
  const res = await git(
    ["-c", "credential.helper=", "-c", "core.askPass=", "ls-remote", probeUrl, "HEAD"],
    8000,
  );
  if (res.ok) return "public";
  if (res.unavailable || res.timedOut) return "unknown";
  const text = `${res.stderr} ${res.stdout}`;
  if (NETWORK_RE.test(text) && !AUTH_RE.test(text)) return "unknown";
  return "non_public";
}
