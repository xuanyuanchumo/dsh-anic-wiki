/**
 * 设置/模型/反馈 DTO 类型（Host/Client 共享）。
 * 边界：纯类型声明，无 Node/DOM 依赖；由 shared/dto 再导出保持既有导入不变。
 * 质量属性：FR-28、FR-31、MNT-01。
 */
import type { KnowledgeBaseCustomConfig, KnowledgeBaseKind } from "./knowledge-bases";
import type { StorageSettingsDto, StorageSettingsPatchDto } from "./storage-dto";

export type RecallRouteSetting = "auto" | "evidence" | "wiki" | "both";
export type CaptureModeSetting = "off" | "proposal";

export interface SettingsConfigDto {
  knowledgeBases: {
    defaultWrite: string;
    recallScope: string[];
    items: Array<{
      id: string;
      kind: KnowledgeBaseKind;
      label: string;
      /** 旧 Host 可缺省；新 Host 始终返回用途说明。 */
      description?: string;
      builtin: boolean;
      captureMode: CaptureModeSetting;
    }>;
  };
  compilation: {
    autoCaptureMode: CaptureModeSetting;
    llmEnabled: boolean;
  };
  recall: {
    enabled: boolean;
    route: RecallRouteSetting;
    deadlineMs: number;
    maxTokens: number;
    evidenceMaxTokens: number;
    wikiMaxTokens: number;
    topK: number;
    wikiTopK: number;
    snapshotMaxTokens: number;
  };
  governance: {
    approvalRequired: boolean;
    proposalRetentionDays: number;
    proposalMaxCount: number;
  };
  observability: { enabled: boolean; retentionDays: number };
  audit: { sessionRecords: boolean };
  ui: {
    enabled: boolean;
    routePrefix: string;
    maxSearchResults: number;
    refreshIntervalMs: number;
  };
  evidence: { maxSourceBytes: number; vectorEnabled: boolean };
  compat: { legacyToolNames: boolean };
  /** 存储/Git 配置投影；旧 Host 可缺省（客户端据此隐藏存储分组）。 */
  storage?: StorageSettingsDto;
}

export interface ModelReasoningEffortDto {
  id: string;
  name: string;
}

export interface ModelOptionDto {
  id: string;
  name: string;
  description?: string;
  reasoningEfforts: ModelReasoningEffortDto[];
  defaultReasoningEffort?: string;
}

export interface ModelGroupDto {
  id: string;
  name: string;
  models: ModelOptionDto[];
}

export interface ModelFailureDto {
  id: string;
  name: string;
  message: string;
}

export interface ModelCurrentDto {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

export interface ModelSettingsDto {
  /** 宿主 agentDefaultModel.saveSelection 可写入时为 true。 */
  canSwitch: boolean;
  reason: string;
  current: ModelCurrentDto | null;
  groups: ModelGroupDto[];
  failures: ModelFailureDto[];
}

export interface SettingsDto {
  /** 宿主 settings 服务可写入当前插件命名空间时为 true。 */
  editable: boolean;
  settingsReason: string;
  revision?: number;
  degraded: string[];
  config: SettingsConfigDto;
  model: ModelSettingsDto;
  /** 已保存但需重载插件后生效的结构性配置字段路径（如 storage.mode）；旧 Host 可缺省。 */
  restartRequired?: string[];
}

export interface SettingsPatchDto {
  knowledgeBases?: {
    defaultWrite?: string;
    recallScope?: string[];
    /** 完整自定义知识库列表；提供时整表替换（最多 16 项）。 */
    custom?: KnowledgeBaseCustomConfig[];
  };
  compilation?: { autoCapture?: { mode?: CaptureModeSetting }; llm?: { enabled?: boolean } };
  recall?: { enabled?: boolean; route?: RecallRouteSetting; topK?: number; wikiTopK?: number };
  governance?: { proposalRetentionDays?: number; proposalMaxCount?: number };
  observability?: { enabled?: boolean; retentionDays?: number };
  audit?: { sessionRecords?: boolean };
  ui?: { maxSearchResults?: number; refreshIntervalMs?: number };
  storage?: StorageSettingsPatchDto;
}

export interface FeedbackRequestDto {
  kind: "wrong" | "missing" | "stale" | "misjudged";
  targetId: string;
  note?: string;
}

export interface FeedbackRecordDto {
  kind: "wrong" | "missing" | "stale" | "misjudged";
  targetId: string;
  noteHash: string;
  createdAt: string;
}

export interface FeedbackResultDto extends FeedbackRecordDto {
  recorded: true;
}

export interface FeedbackListDto {
  items: FeedbackRecordDto[];
}

export interface ModelSwitchRequestDto {
  provider: string;
  model: string;
  reasoningEffort?: string;
}

export interface ModelSwitchResultDto {
  current: ModelCurrentDto;
}
