/**
 * Git 知识根协议文件：anic-wiki-repo.json 读写校验与 .gitignore/.gitattributes 写入。
 * 边界：仅通过 FileGuard 访问知识根受管内协议文件；不执行 git 命令、不管理远端。
 * 失败模式：清单非法/版本过新抛 DomainError（版本过新交由上层进入只读降级）。
 * 质量属性：FR-44、FR-45、SEC-02、COMPAT-02、MNT-01。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { DomainError } from "../contracts/errors";
import { AW_REPO_SCHEMA_VERSION, STORAGE_REPO_KIND } from "../contracts/constants";
import { PLUGIN_VERSION } from "../version";
import type { SnapshotPolicy } from "../shared/storage-config";
import { canonicalJson } from "../core/hash";
import type { FileGuard } from "../stores/file-guard";
import { GITATTRIBUTES, GITIGNORE } from "./git-protocol";

export interface RepoManifest {
  schemaVersion: number;
  repoKind: string;
  createdBy: string;
  snapshotPolicy: SnapshotPolicy;
  packsLock: string;
}

export async function repoPathExists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

export async function writeRepoProtocolFiles(guard: FileGuard, root: string): Promise<void> {
  await guard.atomicWrite(path.join(root, ".gitignore"), GITIGNORE, { maxBytes: 4096 });
  await guard.atomicWrite(path.join(root, ".gitattributes"), GITATTRIBUTES, { maxBytes: 4096 });
}

export async function writeRepoManifest(
  guard: FileGuard,
  root: string,
  snapshotPolicy: SnapshotPolicy,
): Promise<void> {
  const manifest: RepoManifest = {
    schemaVersion: AW_REPO_SCHEMA_VERSION,
    repoKind: STORAGE_REPO_KIND,
    createdBy: `dsh-anic-wiki@${PLUGIN_VERSION}`,
    snapshotPolicy,
    packsLock: "packs.lock.json",
  };
  await guard.atomicWrite(path.join(root, "anic-wiki-repo.json"), `${canonicalJson(manifest)}\n`, {
    maxBytes: 16 * 1024,
  });
}

/** 读取并校验协议清单；不存在返回 undefined，版本过新抛 AW_STORAGE_SCHEMA_TOO_NEW。 */
export async function readRepoManifest(
  guard: FileGuard,
  root: string,
): Promise<RepoManifest | undefined> {
  const text = await guard.readTextIfExists(path.join(root, "anic-wiki-repo.json"), {
    maxBytes: 16 * 1024,
  });
  if (text === undefined) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new DomainError(
      "AW_STORAGE_REPO_CONFLICT",
      "仓库协议清单 anic-wiki-repo.json 不是合法 JSON",
      "检查或从备份恢复仓库协议清单",
    );
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new DomainError("AW_STORAGE_REPO_CONFLICT", "仓库协议清单格式非法", "检查协议清单");
  }
  const obj = raw as Record<string, unknown>;
  if (typeof obj.schemaVersion !== "number" || !Number.isInteger(obj.schemaVersion)) {
    throw new DomainError(
      "AW_STORAGE_REPO_CONFLICT",
      "仓库协议清单缺少 schemaVersion",
      "检查协议清单",
    );
  }
  if (obj.schemaVersion > AW_REPO_SCHEMA_VERSION) {
    throw new DomainError(
      "AW_STORAGE_SCHEMA_TOO_NEW",
      `仓库协议版本 ${obj.schemaVersion} 高于当前支持的 ${AW_REPO_SCHEMA_VERSION}`,
      "升级插件后再写入；当前以只读降级方式保留仓库",
    );
  }
  return {
    schemaVersion: obj.schemaVersion,
    repoKind: typeof obj.repoKind === "string" ? obj.repoKind : STORAGE_REPO_KIND,
    createdBy: typeof obj.createdBy === "string" ? obj.createdBy : "unknown",
    snapshotPolicy: obj.snapshotPolicy === "pages_only" ? "pages_only" : "portable",
    packsLock: typeof obj.packsLock === "string" ? obj.packsLock.slice(0, 80) : "packs.lock.json",
  };
}
