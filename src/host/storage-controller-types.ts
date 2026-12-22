/**
 * 存储运行期控制器契约类型（供 tools/runtime 与适配器共用，避免循环依赖）。
 * 边界：纯类型；不含 Node 依赖与实现。
 * 质量属性：FR-42..FR-52、MNT-01。
 */
import type { ActivityEvent } from "../contracts/events";
import type { ImportService } from "../engines/import-service";
import type { LexicalIndex, ProposalRecord } from "../contracts/ports";
import type { GitCommitResult, GitSyncResult } from "../adapters/git-repo";
import type { RuntimePaths } from "./storage-paths";
import type { FileGuard } from "../stores/file-guard";
import type { BackupResult } from "./storage-backup";
import type { MigratePreview, MigrateRequest, MigrateResult } from "./storage-migrate";
import type { StorageHealthDto } from "../shared/storage-dto";
import type { AnicWikiGitRemoteConfig } from "../shared/storage-config";
import type { PackImportSummary, PackStatus } from "./pack-loader";
import type { PackAction } from "./pack-admin";
import type { PacksDto } from "../shared/ops-dto";
import type { SnapshotRebuildStats } from "./snapshot-store";

export interface StorageRuntimeStatus {
  mode: "local" | "git";
  snapshotPolicy: "portable" | "pages_only";
  packs: PackStatus[];
  remote?: {
    enabled: boolean;
    urlConfigured: boolean;
    syncMode: AnicWikiGitRemoteConfig["syncMode"];
    active: boolean;
  };
  git?: {
    initialized: boolean;
    readOnly: boolean;
    branch: string | null;
    remoteEnabled: boolean;
    syncMode: string;
    lastSync: GitSyncResult | null;
  };
  vectorCache?: { entries: number; bytes: number; models: number };
  /** 已保存但需重载插件后生效的结构性字段路径；为空时省略。 */
  restartRequired?: string[];
}

export interface StorageController {
  readonly paths: RuntimePaths;
  readonly guard: FileGuard;
  bind(io: { importer: ImportService; index: LexicalIndex }): void;
  runStartupKnowledgeTasks(): Promise<void>;
  importPacks(): Promise<PackImportSummary>;
  /** 知识包管理只读快照：配置项 + 启用覆盖 + 最近导入状态 + 审计尾部。 */
  packsSnapshot(): Promise<PacksDto>;
  /** 知识包受控写：enable/disable/reimport，串行执行并写审计事件。 */
  managePack(action: PackAction, packId: string): Promise<PacksDto>;
  rebuild(): Promise<SnapshotRebuildStats>;
  commit(message?: string): Promise<GitCommitResult>;
  sync(): Promise<GitSyncResult>;
  backup(): Promise<BackupResult>;
  migrate(request: MigrateRequest): Promise<MigratePreview | MigrateResult>;
  health(): Promise<StorageHealthDto>;
  onProposalCommitted(proposal: ProposalRecord): Promise<void>;
  status(): Promise<StorageRuntimeStatus>;
  /** 已保存但需重载插件后生效的结构性字段路径；内部会刷新实时配置。 */
  pendingRestart(): string[];
  degraded(): string[];
  dispose(): void;
}

export type { ActivityEvent };
