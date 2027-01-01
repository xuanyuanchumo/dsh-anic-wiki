/**
 * 设置/模型/反馈 DTO 类型（Host/Client 共享）。
 * 边界：纯类型声明，无 Node/DOM 依赖；由 shared/dto 再导出保持既有导入不变。
 * 质量属性：FR-28、FR-31、MNT-01。
 */
import type { KnowledgeBaseCustomConfig, KnowledgeBaseKind } from "./knowledge-bases";
import type { StorageSettingsDto, StorageSettingsPatchDto } from "./storage-dto";

export type RecallRouteSetting = "auto" | "evidence" | "wiki" | "both";
export type CaptureModeSetting = "off" | "proposal";
/** Anic Wiki 自有模型来源：inherit=只读跟随宿主默认模型；custom=本项目独立配置。 */
export type ModelModeSetting = "inherit" | "custom";
/** 当前生效模型的来源：plugin=插件独立配置；host=继承宿主默认模型（只读引用）。 */
export type ModelSourceSetting = "plugin" | "host";

/** 插件保存的模型配置投影（不含任何凭据）。 */
export interface ModelConfigDto {
  mode: ModelModeSetting;
  provider?: string;
  model?: string;
  reasoningEffort?: string;
}

export interface SettingsConfigDto {
  /** 插件自有模型配置投影；旧 Host 可缺省（按 inherit 处理）。 */
  model?: ModelConfigDto;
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
  /** 插件配置命名空间（dsh-anic-wiki）可写时为 true；与宿主 agentDefaultModel 无关。 */
  canSwitch: boolean;
  reason: string;
  /** 当前生效模型：source=plugin 时为插件配置；source=host 时为宿主默认模型（只读引用）。 */
  current: ModelCurrentDto | null;
  /** 生效来源；旧 Host 可缺省，按 host 处理。 */
  source?: ModelSourceSetting;
  /** 宿主当前默认模型（只读参考，绝不写回）；旧 Host 可缺省。 */
  hostCurrent?: ModelCurrentDto | null;
  /** 插件保存的模型配置；旧 Host 可缺省。 */
  config?: ModelConfigDto;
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
  /** 插件自有模型配置：inherit 或 {mode:"custom",provider,model,reasoningEffort?}。 */
  model?: { mode: ModelModeSetting; provider?: string; model?: string; reasoningEffort?: string };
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
  /** inherit=恢复跟随宿主默认模型（仅需 mode）；缺省/custom=保存本项目独立模型。 */
  mode?: ModelModeSetting;
  provider?: string;
  model?: string;
  reasoningEffort?: string;
}

export interface ModelSwitchResultDto {
  /** 保存后的生效模型；inherit 且宿主未配置默认模型时为 null。 */
  current: ModelCurrentDto | null;
  source?: ModelSourceSetting;
  hostCurrent?: ModelCurrentDto | null;
  config?: ModelConfigDto;
  /** 写入后插件命名空间最新 revision（供后续配置保存续用；旧 Host 可缺省）。 */
  revision?: number;
}
