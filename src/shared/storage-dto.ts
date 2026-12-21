/**
 * 存储状态 DTO：存储模式、知识包、git 同步与向量缓存摘要。
 * 职责：供 awiki_status / Web UI 投影；旧 Host 可缺省字段。
 * 边界：只含计数/状态/原因，不含任何绝对路径或凭据。
 * 失败模式：N/A。
 * 质量属性：FR-42..FR-46、COMPAT-02。
 */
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
    } | null;
  };
  vectorCache?: { entries: number; bytes: number; models: number };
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
