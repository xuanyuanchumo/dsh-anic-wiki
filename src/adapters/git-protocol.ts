/**
 * git 知识仓库协议常量与提交信息净化。
 * 职责：集中管理受管路径、忽略规则、gitattributes 与提交说明清洗。
 * 边界：不访问文件系统、不调用 git。
 * 失败模式：N/A。
 * 质量属性：FR-44、FR-45、SEC-02、MNT-02。
 */
import type { AnicWikiGitRemoteConfig } from "../shared/storage-config";

export function cloneRemoteConfig(remote: AnicWikiGitRemoteConfig): AnicWikiGitRemoteConfig {
  return {
    enabled: remote.enabled,
    url: remote.url,
    syncMode: remote.syncMode,
    retry: { max: remote.retry.max, backoffMs: remote.retry.backoffMs },
  };
}

export const MANAGED_PATHS = [
  "vault",
  "sources",
  "raw",
  "packs.lock.json",
  "anic-wiki-repo.json",
  ".gitattributes",
  ".gitignore",
] as const;

export const GITIGNORE = [
  "# anic-wiki managed ignore: derived/state files must never enter version control",
  "derived/",
  "cache/",
  "queue/",
  "observability/",
  "**/.proposals/",
  "**/.errorbook/",
  "vault/index.md",
  "*.tmp-*",
  "",
].join("\n");

export const GITATTRIBUTES = [
  "* text=auto eol=lf",
  "*.md text eol=lf",
  "*.json text eol=lf",
  "",
].join("\n");

export function cleanMessage(message: string): string {
  const single = message
    .replace(/[\r\n\t]+/g, " ")
    // eslint-disable-next-line no-control-regex -- 有意剥离控制字符
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  return (single || "anic-wiki: update knowledge").slice(0, 120);
}
