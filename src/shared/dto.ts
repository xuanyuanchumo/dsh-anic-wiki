/**
 * Host/Client 共享 DTO 类型。
 * 职责：字段命名唯一真相源，供工具、只读 API 与 React 视图使用。
 * 边界：纯类型/常量，无 Node/DOM 依赖。
 * 失败模式：N/A。
 * 质量属性：FR-28、MNT-01。
 */
import type {
  KnowledgeBaseCustomConfig,
  KnowledgeBaseKind,
  KnowledgeBaseSummaryDto,
} from "./knowledge-bases";
import type { AppliesTo, QueryContext } from "./applicability";
import type { SlicePaginationDto } from "./kb-dto";
import type { DocumentSourceMeta, DocumentSourceType } from "../contracts/ports";

export type { KnowledgeBaseSummaryDto } from "./knowledge-bases";
export type {
  KnowledgeBaseDocumentChunkDto,
  KnowledgeBaseDocumentDetailDto,
  KnowledgeBaseStudyAction,
  KnowledgeBaseStudyCitationDto,
  KnowledgeBaseStudyHistoryTurn,
  KnowledgeBaseStudyRequestDto,
  KnowledgeBaseStudyResultDto,
  KnowledgeBaseStudyTarget,
  SlicePaginationDto,
} from "./kb-dto";

export interface SearchItemDto {
  docId: string;
  chunkId: number;
  headingPath: string;
  snippet: string;
  score: number;
  offsets: { start: number; end: number };
  /** 来源类型与受控元数据（网页 URL/站点/抓取时间、工作区哈希等）；旧索引可缺省。 */
  sourceType?: DocumentSourceType;
  sourceMeta?: DocumentSourceMeta;
  /** 文档归属知识库（v0.8.0 起由检索增强提供）；旧 Host 可缺省，客户端 fail-soft。 */
  kbId?: string;
}

export interface SearchResultDto {
  items: SearchItemDto[];
  truncated: boolean;
  degradedReasons: string[];
}

export interface RecallTraceItem {
  traceId: string;
  sessionHash: string;
  turn: number;
  route: "evidence" | "wiki" | "both" | "none";
  reason: string;
  latencyMs: number;
  tokens: { evidence: number; wiki: number; total: number };
  droppedIds: string[];
  droppedPlanes?: "wiki" | "evidence" | "both" | null;
  degraded: boolean;
  createdAt: string;
  /** 本次召回生效的知识库范围；缺省/空数组表示全部知识库。 */
  kbScope?: string[];
  /** 本次召回推断/显式使用的版本查询上下文。 */
  queryContext?: QueryContext;
  /** 本次召回使用的 as-of 时点（ISO）。 */
  asOf?: string;
  /** 因适用性不匹配被软降权的页面与原因（仅页面 ID + 原因，不含正文）。 */
  applicabilityNotes?: Array<{ pageId: string; reasons: string[] }>;
  /** 因 supersededBy/有效期/as-of 被硬过滤的页面 ID。 */
  ineligiblePageIds?: string[];
}

export interface RecallTraceDto {
  items: RecallTraceItem[];
}

export interface ProposalItemDto {
  proposalId: string;
  kind: "chronicle" | "page" | "repair";
  targetPageId: string;
  origin: string;
  status: "pending" | "committed" | "denied" | "expired";
  summary: string;
  createdAt: string;
  sources: string[];
  /** 提案目标知识库（旧提案缺省时由页面/类型推断）。 */
  kbId?: string;
}

export interface ProposalDto {
  items: ProposalItemDto[];
  truncated: boolean;
  degraded: string[];
}

import type { StorageSettingsDto, StorageSettingsPatchDto, StorageStatusDto } from "./storage-dto";
export type {
  StorageHealthDto,
  StorageSettingsDto,
  StorageSettingsPatchDto,
  StorageStatusDto,
} from "./storage-dto";

export interface StatusDto {
  version: string;
  host: {
    version: string;
    caps: { available: number; total: number; missing: string[] };
    degraded: string[];
  };
  evidence: {
    backend: "sqlite-fts5" | "memory" | "unavailable";
    documents: number;
    chunks: number;
  };
  compilation: {
    vault: "fs" | "memory" | "unavailable";
    pages: number;
    proposalsPending: number;
  };
  observability: {
    enabled: boolean;
    retentionDays: number;
  };
  tools: {
    registered: number;
    failed: number;
  };
  lastRecall: RecallTraceItem | null;
  degraded: string[];
  ui: {
    enabled: boolean;
    reason: string;
  };
  /** 多知识库注册表与计数摘要；旧 Host 可缺省，客户端回退内置三类。 */
  knowledgeBases?: KnowledgeBaseSummaryDto[];
  /** 当前生效的默认写入与逐轮召回范围摘要；旧 Host 可缺省。 */
  knowledgeBaseConfig?: {
    defaultWrite: string;
    /** 空数组表示全部知识库。 */
    recallScope: string[];
  };
  /** 存储模式/知识包/git/向量缓存摘要；旧 Host 可缺省。 */
  storage?: StorageStatusDto;
}

export type { PageTypeDto } from "./page-types";
import type { PageTypeDto } from "./page-types";

export interface KnowledgeBasePageItemDto {
  pageId: string;
  title: string;
  type: PageTypeDto;
  summary: string;
  updated: string;
  sources: number;
}

export interface KnowledgeBaseDocumentItemDto {
  docId: string;
  sourceName: string;
  chunkCount: number;
  importedAt: string;
  /** 来源类型；旧索引可缺省（按 file 处理）。 */
  sourceType?: DocumentSourceType;
}

/** 单个知识库详情（/kb?kb=...）：不暴露 sourcePath 等本地路径。 */
export interface KnowledgeBaseDetailDto {
  kb: KnowledgeBaseSummaryDto;
  isDefaultWrite: boolean;
  inRecallScope: boolean;
  recallScopeAll: boolean;
  pages: KnowledgeBasePageItemDto[];
  documents: KnowledgeBaseDocumentItemDto[];
  truncated: boolean;
  degraded: string[];
  /** 页面/文档独立分页元数据；旧 Host 可缺省，客户端缺省时隐藏分页控件。 */
  pagination?: {
    pages: SlicePaginationDto;
    documents: SlicePaginationDto;
  };
}

/** 只读页面详情（/kb/page?kb=&pageId=）：正文截断到 20000 字符，不含 sourcePath。 */
export interface KnowledgeBasePageDetailDto {
  kbId: string;
  pageId: string;
  title: string;
  type: PageTypeDto;
  summary: string;
  tags: string[];
  aliases: string[];
  updated: string;
  sources: string[];
  body: string;
  bodyTruncated: boolean;
  degraded: string[];
  /** 页面适用性/有效期元数据（只读展示；旧 Host 可缺省）。 */
  appliesTo?: AppliesTo;
  validFrom?: string;
  validUntil?: string;
  supersededBy?: string;
}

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

export type {
  HealthBaselineDriftDto,
  HealthBaselineStateDto,
  HealthConflictDto,
  HealthConflictKindDto,
  HealthMissingApplicabilityDto,
  HealthOverviewDto,
  HealthStaleDto,
  HealthStaleReasonDto,
} from "./health-dto";

export const UI_ROUTES = {
  status: "/status",
  search: "/search",
  recall: "/recall",
  proposals: "/proposals",
  kb: "/kb",
  kbPage: "/kb/page",
  kbDocument: "/kb/document",
  kbStudy: "/kb/study",
  health: "/health",
  settings: "/settings",
  config: "/config",
  model: "/model",
  feedback: "/feedback",
} as const;

export type UiReadRoute =
  | "status"
  | "search"
  | "recall"
  | "proposals"
  | "kb"
  | "health"
  | "settings";
export type UiWriteRoute = "config" | "model" | "feedback" | "kbStudy";
export type UiRoute = keyof typeof UI_ROUTES;

export interface UiApiErrorDto {
  ok: false;
  code: string;
  text: string;
  fix: string;
}
