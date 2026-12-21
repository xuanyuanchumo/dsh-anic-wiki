/**
 * git 知识包来源物化：把配置的公开 GitHub 仓库克隆到 derived/cache/packs/<id> 并复用本地缓存。
 * 职责：URL/版本校验、原子换入、离线复用上次缓存的包目录。
 * 边界：仅允许公开 GitHub https 仓库；不存凭据；不执行 hooks；不删除用户本地目录（仅缓存目录内替换）。
 * 失败模式：URL 非法抛 AW_PACK_SOURCE_DENIED；克隆失败抛 AW_DEGRADED，保留旧缓存。
 * 质量属性：FR-42、SEC-02、REL-05。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { DomainError } from "../contracts/errors";
import { normalizeGitHubRepoUrl, type AnicWikiPackConfig } from "../shared/storage-config";
import { canonicalJson } from "../core/hash";
import type { FileGuard } from "../stores/file-guard";
import { runGit, redactGitError } from "../adapters/git-cli";
import { assertNoSymlinkAncestors } from "./storage-paths";

function safeVersion(version: string | undefined): string | undefined {
  if (!version) return undefined;
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/.test(version)) {
    throw new DomainError(
      "AW_PACK_SOURCE_DENIED",
      "知识包 git 版本/tag 非法",
      "使用字母数字、点、下划线和斜杠，且不以连字符开头",
    );
  }
  if (version.includes("..") || version.startsWith("-") || version.endsWith("/")) {
    throw new DomainError(
      "AW_PACK_SOURCE_DENIED",
      "知识包 git 版本/tag 非法",
      "检查 storage.packs[].version",
    );
  }
  return version;
}

export function createGitPackMaterializer(options: {
  cacheDir: string;
  guard: FileGuard;
  warn?: (message: string) => void;
}): (pack: AnicWikiPackConfig) => Promise<string> {
  const packsCache = path.join(options.cacheDir, "packs");
  return async (pack) => {
    if (pack.source !== "git") {
      throw new DomainError(
        "AW_PACK_SOURCE_DENIED",
        "知识包来源不是 git",
        "检查 storage.packs[].source",
      );
    }
    const repo = normalizeGitHubRepoUrl(pack.ref, false);
    if (!repo) {
      throw new DomainError(
        "AW_PACK_SOURCE_DENIED",
        "知识包 git 仓库只允许 https://github.com/<owner>/<repo>.git",
        "改用公开 GitHub 仓库地址，或使用 local-dir / release-asset 来源",
      );
    }
    const version = safeVersion(pack.version);
    await options.guard.ensureDir(packsCache);
    const dest = path.join(packsCache, pack.id);
    const markerPath = `${dest}.source.json`;
    const desired = canonicalJson({ repo, version: version ?? "" });
    try {
      const existingMarker = await options.guard.readTextIfExists(markerPath, { maxBytes: 4096 });
      if (existingMarker !== undefined && existingMarker.trim() === desired) {
        const hasManifest = await fs
          .lstat(path.join(dest, "pack.json"))
          .then((st) => st.isFile())
          .catch(() => false);
        if (hasManifest) return dest;
      }
    } catch {
      /* 缓存标记损坏时重新克隆 */
    }
    const tmp = path.join(packsCache, `.tmp-${pack.id}-${process.pid}-${Date.now().toString(36)}`);
    const args = ["clone", "--depth", "1"];
    if (version) args.push("--branch", version, "--single-branch");
    args.push("--", repo, tmp);
    const res = await runGit(args, { cwd: packsCache, timeoutMs: 60_000 });
    if (!res.ok) {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
      const detail = res.unavailable ? "git 不可用" : redactGitError(res.stderr || res.stdout);
      throw new DomainError(
        "AW_DEGRADED",
        `知识包 git 克隆失败：${detail}`,
        "检查网络、公开仓库地址与版本；已有缓存包会继续使用",
      );
    }
    try {
      await fs.lstat(path.join(tmp, "pack.json"));
      await assertNoSymlinkAncestors(dest);
      await fs.rm(dest, { recursive: true, force: true }).catch(() => undefined);
      await fs.rename(tmp, dest);
      await options.guard.atomicWrite(markerPath, `${desired}\n`, { maxBytes: 4096 });
      return dest;
    } catch (err) {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
      options.warn?.(
        `anic-wiki: 知识包 git 缓存写入失败：${err instanceof Error ? err.message : String(err)}`,
      );
      throw new DomainError(
        "AW_DEGRADED",
        "知识包 git 缓存更新失败",
        "检查 derived/cache 权限后重试，或稍后使用已有缓存",
      );
    }
  };
}
