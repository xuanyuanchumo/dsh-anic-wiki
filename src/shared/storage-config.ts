/**
 * 存储配置契约与纯校验（L0）：默认值、枚举、路径文本与 GitHub 远端 URL 校验。
 * 职责：供 config schema、normalizeConfig、Host 存储布局与 Git 适配器共享同一套口径。
 * 边界：零 Node/DOM 依赖；不访问文件系统；不读取环境变量；不含凭据。
 * 失败模式：非法值回默认并写入 degraded；不抛异常。
 * 质量属性：FR-42、FR-43、SEC-02、COMPAT-02、MNT-01。
 */
export type StorageMode = "local" | "git";
export type SnapshotPolicy = "portable" | "pages_only";
export type PackSource = "local-dir" | "git" | "release-asset";
export type CommitStrategy = "onApproval" | "manual";
export type SyncMode = "manual" | "onStartup" | "afterCommit";

export const STORAGE_RETRY_MAX_LIMIT = 10;
export const STORAGE_RETRY_BACKOFF_MIN_MS = 100;
export const STORAGE_RETRY_BACKOFF_MAX_MS = 60_000;

export interface AnicWikiPackConfig {
  id: string;
  source: PackSource;
  /** 本地目录/本地 tar.gz 路径，或公开 GitHub 仓库 URL（git 来源）。 */
  ref: string;
  /** git 来源的 tag/分支名；可选。 */
  version?: string;
  enabled: boolean;
}

export interface AnicWikiGitRemoteConfig {
  enabled: boolean;
  url: string;
  syncMode: SyncMode;
  retry: { max: number; backoffMs: number };
}

export interface AnicWikiGitConfig {
  localDir?: string;
  branch: string;
  autoInit: boolean;
  commitStrategy: CommitStrategy;
  remote: AnicWikiGitRemoteConfig;
}

export interface AnicWikiStorageConfig {
  mode: StorageMode;
  dataRoot?: string;
  snapshotPolicy: SnapshotPolicy;
  derivedDir?: string;
  git: AnicWikiGitConfig;
  packs: AnicWikiPackConfig[];
}

export const DEFAULT_STORAGE_CONFIG: AnicWikiStorageConfig = {
  mode: "local",
  snapshotPolicy: "portable",
  git: {
    branch: "main",
    autoInit: true,
    commitStrategy: "onApproval",
    remote: {
      enabled: false,
      url: "",
      syncMode: "manual",
      retry: { max: 3, backoffMs: 500 },
    },
  },
  packs: [],
};

// eslint-disable-next-line no-control-regex -- 有意匹配需要拒绝的控制字符
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const PACK_ID_RE = /^[a-z0-9][a-z0-9._-]{2,60}$/;
const BRANCH_RE = /^[A-Za-z0-9._/-]{1,80}$/;
const GITHUB_HTTPS_RE =
  /^https:\/\/github\.com\/([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?$/;
const GITHUB_SSH_RE =
  /^git@github\.com:([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100}?)(?:\.git)?$/;

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function cleanString(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen || CONTROL_RE.test(trimmed)) return undefined;
  return trimmed;
}

function hasUnsafeSegments(value: string): boolean {
  return value.split(/[\\/]+/).some((seg) => seg === ".." || seg === ".");
}

/** 校验并规范化 GitHub 仓库地址（https 或 SSH，无 userinfo/query/hash；拒绝本地路径与其他主机）。 */
export function normalizeGitHubRepoUrl(raw: unknown, allowSsh = true): string | undefined {
  const trimmed = cleanString(raw, 512);
  if (!trimmed || /[?#]/.test(trimmed) || /\s/.test(trimmed)) return undefined;
  const m = GITHUB_HTTPS_RE.exec(trimmed) ?? (allowSsh ? GITHUB_SSH_RE.exec(trimmed) : null);
  if (!m) return undefined;
  const owner = m[1]!;
  const repo = m[2]!;
  if (owner === "." || owner === ".." || repo === "." || repo === ".." || repo === ".git") {
    return undefined;
  }
  return trimmed.endsWith(".git") ? trimmed : `${trimmed}.git`;
}

/** 规范化远端 URL 用于 origin 一致性比较（去除尾部斜杠并补 .git）。 */
export function canonicalGitHubRepoUrl(raw: string): string | undefined {
  const normalized = normalizeGitHubRepoUrl(raw);
  if (!normalized) return undefined;
  return normalized.replace(/\/+$/, "").toLowerCase();
}

function cleanPath(raw: unknown, maxLen: number): string | undefined {
  const value = cleanString(raw, maxLen);
  if (!value || hasUnsafeSegments(value)) return undefined;
  return value;
}

function cleanBranch(raw: unknown): string | undefined {
  const value = cleanString(raw, 80);
  if (!value || !BRANCH_RE.test(value)) return undefined;
  if (
    value.startsWith("-") ||
    value.startsWith("/") ||
    value.endsWith("/") ||
    value.endsWith(".lock")
  ) {
    return undefined;
  }
  if (value.includes("..") || value.includes("//") || value === "." || value === "..")
    return undefined;
  return value;
}

/** 校验并规范化受管分支名；供设置 patch 与配置规范化共用同一口径。 */
export function normalizeStorageBranch(raw: unknown): string | undefined {
  return cleanBranch(raw);
}

/** 同步失败重试次数（0–10 的整数）。 */
export function isValidStorageRetryMax(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= STORAGE_RETRY_MAX_LIMIT
  );
}

/** 退避毫秒（100–60000 之间的有限数，规范化时向下取整）。 */
export function isValidStorageRetryBackoffMs(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= STORAGE_RETRY_BACKOFF_MIN_MS &&
    value <= STORAGE_RETRY_BACKOFF_MAX_MS
  );
}

function normalizePackEntry(raw: unknown): AnicWikiPackConfig | undefined {
  if (!isObj(raw)) return undefined;
  const id = cleanString(raw.id, 61);
  if (!id || !PACK_ID_RE.test(id)) return undefined;
  const source =
    raw.source === "local-dir" || raw.source === "git" || raw.source === "release-asset"
      ? raw.source
      : undefined;
  if (!source) return undefined;
  const rawRef = cleanString(raw.ref, 1024);
  if (!rawRef) return undefined;
  let ref: string;
  if (source === "git") {
    const repo = normalizeGitHubRepoUrl(rawRef, false);
    if (!repo) return undefined;
    ref = repo;
  } else {
    const local = cleanPath(rawRef, 1024);
    if (!local) return undefined;
    ref = local;
  }
  let version: string | undefined;
  if (raw.version !== undefined && raw.version !== "") {
    const cleanVersion = cleanString(raw.version, 64);
    if (!cleanVersion) return undefined;
    version = cleanVersion;
  }
  return {
    id,
    source,
    ref,
    ...(version ? { version } : {}),
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : true,
  };
}

/** 规范化存储配置；非法字段回默认并通过 degraded 输出具体键名。 */
export function normalizeStorageConfig(raw: unknown, degraded: string[]): AnicWikiStorageConfig {
  const src = isObj(raw) ? raw : {};
  const mode = src.mode === "local" || src.mode === "git" ? src.mode : "local";
  if (src.mode !== undefined && src.mode !== "local" && src.mode !== "git") {
    degraded.push("config:storage.mode");
  }
  let dataRoot: string | undefined;
  if (src.dataRoot !== undefined && src.dataRoot !== "") {
    dataRoot = cleanPath(src.dataRoot, 1024);
    if (!dataRoot) degraded.push("config:storage.dataRoot");
  }
  const snapshotPolicy =
    src.snapshotPolicy === "portable" || src.snapshotPolicy === "pages_only"
      ? src.snapshotPolicy
      : "portable";
  if (
    src.snapshotPolicy !== undefined &&
    src.snapshotPolicy !== "portable" &&
    src.snapshotPolicy !== "pages_only"
  ) {
    degraded.push("config:storage.snapshotPolicy");
  }
  let derivedDir: string | undefined;
  if (src.derivedDir !== undefined && src.derivedDir !== "") {
    derivedDir = cleanPath(src.derivedDir, 1024);
    if (!derivedDir) degraded.push("config:storage.derivedDir");
  }
  const gitRaw = isObj(src.git) ? src.git : {};
  let localDir: string | undefined;
  if (gitRaw.localDir !== undefined && gitRaw.localDir !== "") {
    localDir = cleanPath(gitRaw.localDir, 1024);
    if (!localDir) degraded.push("config:storage.git.localDir");
  }
  const branch = cleanBranch(gitRaw.branch) ?? "main";
  if (gitRaw.branch !== undefined && cleanBranch(gitRaw.branch) === undefined) {
    degraded.push("config:storage.git.branch");
  }
  const autoInit = typeof gitRaw.autoInit === "boolean" ? gitRaw.autoInit : true;
  if (gitRaw.autoInit !== undefined && typeof gitRaw.autoInit !== "boolean") {
    degraded.push("config:storage.git.autoInit");
  }
  const commitStrategy =
    gitRaw.commitStrategy === "manual" || gitRaw.commitStrategy === "onApproval"
      ? gitRaw.commitStrategy
      : "onApproval";
  if (
    gitRaw.commitStrategy !== undefined &&
    gitRaw.commitStrategy !== "manual" &&
    gitRaw.commitStrategy !== "onApproval"
  ) {
    degraded.push("config:storage.git.commitStrategy");
  }
  const remoteRaw = isObj(gitRaw.remote) ? gitRaw.remote : {};
  let remoteUrl = "";
  if (remoteRaw.url !== undefined && remoteRaw.url !== "") {
    const rawUrl = cleanString(remoteRaw.url, 512);
    const normalizedUrl = rawUrl ? normalizeGitHubRepoUrl(rawUrl) : undefined;
    if (!normalizedUrl) degraded.push("config:storage.git.remote.url");
    else remoteUrl = normalizedUrl;
  }
  let enabled = typeof remoteRaw.enabled === "boolean" ? remoteRaw.enabled : false;
  if (remoteRaw.enabled !== undefined && typeof remoteRaw.enabled !== "boolean") {
    degraded.push("config:storage.git.remote.enabled");
  }
  if (enabled && !remoteUrl) {
    degraded.push("config:storage.git.remote.url");
    enabled = false;
  }
  const syncMode =
    remoteRaw.syncMode === "manual" ||
    remoteRaw.syncMode === "onStartup" ||
    remoteRaw.syncMode === "afterCommit"
      ? remoteRaw.syncMode
      : "manual";
  if (
    remoteRaw.syncMode !== undefined &&
    remoteRaw.syncMode !== "manual" &&
    remoteRaw.syncMode !== "onStartup" &&
    remoteRaw.syncMode !== "afterCommit"
  ) {
    degraded.push("config:storage.git.remote.syncMode");
  }
  const retryRaw = isObj(remoteRaw.retry) ? remoteRaw.retry : {};
  let retryMax = 3;
  if (retryRaw.max !== undefined) {
    if (!isValidStorageRetryMax(retryRaw.max)) {
      degraded.push("config:storage.git.remote.retry.max");
    } else {
      retryMax = retryRaw.max;
    }
  }
  let retryBackoffMs = 500;
  if (retryRaw.backoffMs !== undefined) {
    if (!isValidStorageRetryBackoffMs(retryRaw.backoffMs)) {
      degraded.push("config:storage.git.remote.retry.backoffMs");
    } else {
      retryBackoffMs = Math.floor(retryRaw.backoffMs);
    }
  }
  const packs: AnicWikiPackConfig[] = [];
  if (src.packs !== undefined) {
    if (!Array.isArray(src.packs)) {
      degraded.push("config:storage.packs");
    } else {
      const ids = new Set<string>();
      for (const item of src.packs.slice(0, 16)) {
        const pack = normalizePackEntry(item);
        if (!pack || ids.has(pack.id)) {
          degraded.push("config:storage.packs");
          continue;
        }
        ids.add(pack.id);
        packs.push(pack);
      }
      if (src.packs.length > 16) degraded.push("config:storage.packs");
    }
  }
  return {
    mode,
    ...(dataRoot ? { dataRoot } : {}),
    snapshotPolicy,
    ...(derivedDir ? { derivedDir } : {}),
    git: {
      ...(localDir ? { localDir } : {}),
      branch,
      autoInit,
      commitStrategy,
      remote: {
        enabled,
        url: remoteUrl,
        syncMode,
        retry: { max: retryMax, backoffMs: retryBackoffMs },
      },
    },
    packs,
  };
}
