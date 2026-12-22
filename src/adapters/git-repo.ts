/**
 * 本地 git 仓库适配器：协议清单、受管路径提交、可选远端同步（快进/有限变基/冲突中止）。
 * 职责：仅维护知识根受管文件；不代建远端、不存凭据、不使用 --force、不执行 hooks。
 * 边界：拒绝符号链接与 origin 不一致；同步冲突/脏工作区/认证失败结构化返回，不覆盖本地提交。
 * 失败模式：git 缺失/清单版本过新抛出可识别 DomainError；同步失败返回 degraded 结果并记录原因。
 * 质量属性：FR-44、FR-45、REL-05、SEC-02、SEC-03、COMPAT-02。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { DomainError } from "../contracts/errors";
import {
  AW_REPO_SCHEMA_VERSION,
  STORAGE_REPO_KIND,
  PACK_SCHEMA_VERSION,
} from "../contracts/constants";
import { PLUGIN_VERSION } from "../version";
import type { AnicWikiGitRemoteConfig, SnapshotPolicy } from "../shared/storage-config";
import { canonicalJson, sha256Hex } from "../core/hash";
import type { FileGuard } from "../stores/file-guard";
import { runGit, gitAvailable, redactGitError, type GitRunResult } from "./git-cli";
import {
  cleanMessage,
  cloneRemoteConfig,
  GITATTRIBUTES,
  GITIGNORE,
  MANAGED_PATHS,
} from "./git-protocol";
import { runGitSyncOnce, type GitSyncResult } from "./git-sync";
export type { GitSyncResult } from "./git-sync";

export interface RepoManifest {
  schemaVersion: number;
  repoKind: string;
  createdBy: string;
  snapshotPolicy: SnapshotPolicy;
  packsLock: string;
}

export interface GitRepoOptions {
  root: string;
  guard: FileGuard;
  branch: string;
  autoInit: boolean;
  snapshotPolicy: SnapshotPolicy;
  remote: AnicWikiGitRemoteConfig;
  now: () => Date;
  remoteUrlValidator?: (url: string) => boolean;
  warn?: (message: string) => void;
}

export interface GitCommitResult {
  committed: boolean;
  hash?: string;
}

export interface GitRepoStatus {
  initialized: boolean;
  readOnly: boolean;
  branch: string | null;
  remoteEnabled: boolean;
  syncMode: AnicWikiGitRemoteConfig["syncMode"];
  lastSync: GitSyncResult | null;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.lstat(p);
    return true;
  } catch {
    return false;
  }
}

export class GitRepository {
  private readonly root: string;
  private readOnly = false;
  private initialized = false;
  private lastSync: GitSyncResult | null = null;
  private disposed = false;
  private remoteConfig: AnicWikiGitRemoteConfig;

  constructor(private readonly options: GitRepoOptions) {
    this.root = options.root;
    this.remoteConfig = cloneRemoteConfig(options.remote);
  }

  /** 运行期热更新远端配置（URL/启用/同步时机/重试）；配置变化时清空上一次同步结果。 */
  reconfigure(next: { remote?: AnicWikiGitRemoteConfig }): boolean {
    if (!next.remote) return false;
    const incoming = cloneRemoteConfig(next.remote);
    if (canonicalJson(incoming) === canonicalJson(this.remoteConfig)) return false;
    this.remoteConfig = incoming;
    this.lastSync = null;
    return true;
  }

  get isReadOnly(): boolean {
    return this.readOnly;
  }

  private async git(args: readonly string[], timeoutMs = 30_000): Promise<GitRunResult> {
    return runGit(args, { cwd: this.root, timeoutMs });
  }

  private async writeProtocolFiles(): Promise<void> {
    await this.options.guard.atomicWrite(path.join(this.root, ".gitignore"), GITIGNORE, {
      maxBytes: 4096,
    });
    await this.options.guard.atomicWrite(path.join(this.root, ".gitattributes"), GITATTRIBUTES, {
      maxBytes: 4096,
    });
  }

  private async writeManifest(): Promise<void> {
    const manifest: RepoManifest = {
      schemaVersion: AW_REPO_SCHEMA_VERSION,
      repoKind: STORAGE_REPO_KIND,
      createdBy: `dsh-anic-wiki@${PLUGIN_VERSION}`,
      snapshotPolicy: this.options.snapshotPolicy,
      packsLock: "packs.lock.json",
    };
    await this.options.guard.atomicWrite(
      path.join(this.root, "anic-wiki-repo.json"),
      `${canonicalJson(manifest)}\n`,
      { maxBytes: 16 * 1024 },
    );
  }

  private async readManifest(): Promise<RepoManifest | undefined> {
    const text = await this.options.guard.readTextIfExists(
      path.join(this.root, "anic-wiki-repo.json"),
      { maxBytes: 16 * 1024 },
    );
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
      this.readOnly = true;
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

  async init(): Promise<void> {
    await this.options.guard.ensureDir(this.root);
    if (!(await gitAvailable(this.root))) {
      throw new DomainError(
        "AW_STORAGE_GIT_UNAVAILABLE",
        "系统未安装 git 或 git 不可执行",
        "安装 git 后重载插件，或改用 storage.mode=local",
      );
    }
    const gitDirExists = await exists(path.join(this.root, ".git"));
    if (!gitDirExists) {
      const entries = await fs.readdir(this.root);
      if (entries.length > 0 && !this.options.autoInit) {
        throw new DomainError(
          "AW_STORAGE_REPO_CONFLICT",
          "目标目录非空且尚未初始化 git，拒绝自动接管",
          "使用空目录或自行初始化已有仓库后再配置 storage.git.localDir",
        );
      }
      if (entries.length > 0 && !entries.every((n) => n === ".gitkeep")) {
        throw new DomainError(
          "AW_STORAGE_REPO_CONFLICT",
          "目标目录已有内容但无 git 仓库与协议清单，需显式采用现有目录",
          "选择空目录或使用包含 anic-wiki-repo.json 的合法仓库",
        );
      }
      const initRes = await this.git(["init", "-b", this.options.branch]);
      if (!initRes.ok) {
        const fallback = await this.git(["init"]);
        if (!fallback.ok) {
          throw new DomainError("AW_DEGRADED", "git init 失败", "检查目标目录权限或 git 版本");
        }
        await this.git(["symbolic-ref", "HEAD", `refs/heads/${this.options.branch}`]);
      }
    }
    const probe = await this.git(["rev-parse", "--git-dir"], 5000);
    if (!probe.ok) {
      throw new DomainError(
        probe.unavailable ? "AW_STORAGE_GIT_UNAVAILABLE" : "AW_STORAGE_REPO_CONFLICT",
        "知识根不是合法 git 仓库",
        "检查 storage.git.localDir 与 .git 目录",
      );
    }
    const manifest = await this.readManifest();
    if (!manifest) {
      if (!(await exists(path.join(this.root, ".git")))) {
        throw new DomainError(
          "AW_STORAGE_REPO_CONFLICT",
          "仓库缺少协议清单 anic-wiki-repo.json",
          "使用 autoInit 的空目录或补齐协议清单",
        );
      }
      if (!this.options.autoInit) {
        throw new DomainError(
          "AW_STORAGE_REPO_CONFLICT",
          "已有 git 仓库缺少协议清单，autoInit=false 时拒绝写入",
          "补齐 anic-wiki-repo.json 或设置 storage.git.autoInit=true",
        );
      }
      try {
        await this.writeManifest();
      } catch (err) {
        throw new DomainError(
          "AW_STORAGE_REPO_CONFLICT",
          `仓库协议清单写入失败：${redactGitError(err instanceof Error ? err.message : String(err))}`,
          "检查目录写权限与符号链接",
        );
      }
    } else if (manifest.repoKind !== STORAGE_REPO_KIND) {
      throw new DomainError(
        "AW_STORAGE_REPO_CONFLICT",
        "仓库协议清单 repoKind 不匹配",
        "确认该目录属于 anic-wiki 知识根",
      );
    }
    await this.writeProtocolFiles();
    this.initialized = true;
  }

  private async ensureWritable(): Promise<void> {
    if (this.readOnly) {
      throw new DomainError(
        "AW_STORAGE_SCHEMA_TOO_NEW",
        "仓库协议版本高于当前插件支持，已进入只读降级",
        "升级插件后再写入",
      );
    }
    if (!this.initialized) {
      throw new DomainError(
        "AW_STORAGE_REPO_CONFLICT",
        "本地 git 仓库尚未初始化",
        "检查 storage.mode 与 git 配置后重载插件",
      );
    }
  }

  async commitManaged(message: string): Promise<GitCommitResult> {
    await this.ensureWritable();
    if (await exists(path.join(this.root, ".git", "index.lock"))) {
      throw new DomainError(
        "AW_STORAGE_REPO_CONFLICT",
        "检测到 git index.lock 残留",
        "确认无其他 git 进程运行后手动清理 index.lock",
      );
    }
    const existingPaths: string[] = [];
    for (const rel of MANAGED_PATHS) {
      if (await exists(path.join(this.root, rel))) existingPaths.push(rel);
    }
    if (existingPaths.length === 0) return { committed: false };
    const addRes = await this.git(["add", "--", ...existingPaths]);
    if (!addRes.ok) {
      throw new DomainError(
        "AW_DEGRADED",
        `git add 失败：${redactGitError(addRes.stderr || addRes.stdout)}`,
        "检查仓库状态与文件权限",
      );
    }
    const diff = await this.git(["diff", "--cached", "--quiet"]);
    if (diff.ok || diff.code === 0) return { committed: false };
    if (diff.code !== 1) {
      throw new DomainError(
        "AW_DEGRADED",
        `git diff 检查失败：${redactGitError(diff.stderr)}`,
        "检查仓库是否损坏",
      );
    }
    const identity: string[] = [];
    const email = await this.git(["config", "--get", "user.email"], 5000);
    if (!email.ok || !email.stdout) {
      identity.push("-c", "user.name=anic-wiki", "-c", "user.email=anic-wiki@localhost");
    }
    const commitRes = await this.git([
      ...identity,
      "commit",
      "--no-verify",
      "--no-gpg-sign",
      "-m",
      cleanMessage(message),
    ]);
    if (!commitRes.ok) {
      throw new DomainError(
        "AW_DEGRADED",
        `git commit 失败：${redactGitError(commitRes.stderr || commitRes.stdout)}`,
        "检查 git 配置与仓库状态",
      );
    }
    const head = await this.git(["rev-parse", "--short", "HEAD"], 5000);
    return { committed: true, ...(head.ok ? { hash: head.stdout } : {}) };
  }

  private runSyncOnce(): Promise<GitSyncResult> {
    return runGitSyncOnce({
      git: (args, timeoutMs) => this.git(args, timeoutMs),
      root: this.root,
      branch: this.options.branch,
      remote: this.remoteConfig,
      ...(this.options.remoteUrlValidator
        ? { remoteUrlValidator: this.options.remoteUrlValidator }
        : {}),
      ensureWritable: () => this.ensureWritable(),
      exists,
    });
  }

  /** 手动/启动/提交后同步：网络错误按配置有限退避重试；认证/冲突不重试；绝不强推。 */
  async sync(): Promise<GitSyncResult> {
    if (!this.remoteConfig.enabled) return { status: "disabled" };
    const retry = this.remoteConfig.retry;
    const maxAttempts = Math.max(1, retry.max + 1);
    let result: GitSyncResult = { status: "degraded", reason: "not_run", code: "AW_DEGRADED" };
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (this.disposed) {
        result = { status: "degraded", reason: "disposed", code: "AW_DEGRADED" };
        break;
      }
      result = await this.runSyncOnce();
      result.attempts = attempt;
      if (result.code !== "AW_STORAGE_SYNC_NETWORK" || attempt >= maxAttempts) break;
      const delay = Math.min(5000, retry.backoffMs * 2 ** (attempt - 1));
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    if (
      result.status === "degraded" ||
      result.status === "conflict" ||
      result.status === "blocked"
    ) {
      this.options.warn?.(`anic-wiki: git 同步未完成（${result.reason ?? result.status}）`);
    }
    this.lastSync = result;
    return result;
  }

  async status(): Promise<GitRepoStatus> {
    let branch: string | null = null;
    try {
      if (await exists(path.join(this.root, ".git"))) {
        const res = await this.git(["symbolic-ref", "--short", "HEAD"], 5000);
        if (res.ok && res.stdout) branch = res.stdout;
      }
    } catch {
      /* 状态查询失败时保留 null */
    }
    return {
      initialized: this.initialized,
      readOnly: this.readOnly,
      branch,
      remoteEnabled: this.remoteConfig.enabled,
      syncMode: this.remoteConfig.syncMode,
      lastSync: this.lastSync,
    };
  }

  snapshotFingerprint(): string {
    return sha256Hex(
      canonicalJson({
        root: this.root,
        branch: this.options.branch,
        schema: AW_REPO_SCHEMA_VERSION,
        packSchema: PACK_SCHEMA_VERSION,
      }),
    ).slice(0, 12);
  }

  markDisposed(): void {
    this.disposed = true;
  }
}
