/**
 * 存储状态 DTO：存储模式、知识包、git 同步与向量缓存摘要。
 * 职责：供 awiki_status / Web UI 投影；旧 Host 可缺省字段。
 * 边界：只含计数/状态/原因，不含任何绝对路径或凭据。
 * 失败模式：N/A。
 * 质量属性：FR-42..FR-46、FR-51、COMPAT-02。
 */
import type { CommitStrategy, SnapshotPolicy, StorageMode, SyncMode } from "./storage-config";

/** 设置页可安全配置的存储/Git 字段投影；不包含文件系统路径、凭据或知识包源码。 */
export interface StorageSettingsDto {
  mode: StorageMode;
  snapshotPolicy: SnapshotPolicy;
  git: {
    branch: string;
    autoInit: boolean;
    commitStrategy: CommitStrategy;
    remote: {
      enabled: boolean;
      url: string;
      syncMode: SyncMode;
      retry: { max: number; backoffMs: number };
    };
  };
  packsCount: number;
  /** 是否通过配置文件/环境变量覆盖了 dataRoot/derivedDir/localDir（只给布尔值，不回显路径）。 */
  pathsCustomized: boolean;
}

export interface StorageSettingsPatchDto {
  mode?: StorageMode;
  snapshotPolicy?: SnapshotPolicy;
  git?: {
    branch?: string;
    commitStrategy?: CommitStrategy;
    remote?: {
      enabled?: boolean;
      url?: string;
      syncMode?: SyncMode;
      retry?: { max?: number; backoffMs?: number };
    };
  };
}

export interface StorageStatusDto {
  mode: "local" | "git";
  snapshotPolicy: "portable" | "pages_only";
  packs: Array<{
    id: string;
    version?: string;
    source: "local-dir" | "git" | "release-asset";
    ok: boolean;
    entries: number;
    imported: number;
    replaced: number;
    unchanged: number;
    failed: number;
    reason?: string;
  }>;
  /** 已配置知识包数量（含被覆盖停用/待导入包）；供旧 Host 兼容回退展示知识包管理卡片，旧 Host 可缺省。 */
  configuredPacks?: number;
  git?: {
    initialized: boolean;
    readOnly: boolean;
    branch: string | null;
    remoteEnabled: boolean;
    syncMode: string;
    lastSync: {
      status: string;
      reason?: string;
      code?: string;
      ahead?: number;
      behind?: number;
      attempts?: number;
      /** 冲突文件数（status=conflict 且可枚举时；旧 Host 缺省）。 */
      conflictCount?: number;
      /** 冲突文件仓库相对路径（最多 10 条，已净化，无绝对路径；旧 Host 缺省）。 */
      conflicts?: string[];
    } | null;
  };
  /** 远端配置摘要（含本地模式预配置状态）；不包含 URL/凭据；旧 Host 可缺省。 */
  remote?: {
    enabled: boolean;
    urlConfigured: boolean;
    syncMode: SyncMode;
    active: boolean;
  };
  vectorCache?: { entries: number; bytes: number; models: number };
  /** 已保存但需重载插件后生效的结构性字段路径（如 storage.mode）；旧 Host 可缺省。 */
  restartRequired?: string[];
}

export type StorageSnapshotIssueKindDto = "missing" | "stale";
export type StoragePackDriftKindDto =
  | "load_failed"
  | "version_changed"
  | "entries_changed"
  | "not_recorded"
  | "lock_invalid";

export interface StorageHealthDto {
  mode: "local" | "git";
  snapshotPolicy: "portable" | "pages_only";
  summary: {
    snapshotMissing: number;
    snapshotStale: number;
    packDrift: number;
    packFailed: number;
    repoDiverged: boolean;
    worktreeDirty: boolean;
  };
  snapshotIssues: Array<{
    docId: string;
    title: string;
    kind: StorageSnapshotIssueKindDto;
    detail: string;
  }>;
  packDrift: Array<{
    packId: string;
    version?: string;
    kind: StoragePackDriftKindDto;
    detail: string;
  }>;
  repo: {
    initialized: boolean;
    readOnly: boolean;
    remoteEnabled: boolean;
    branch: string | null;
    dirty: boolean;
    ahead: number;
    behind: number;
    diverged: boolean;
    detail: string;
  } | null;
}
