/**
 * Host/Client 共享 DTO 类型。
 * 职责：字段命名唯一真相源，供工具、只读 API 与 React 视图使用。
 * 边界：纯类型/常量，无 Node/DOM 依赖。
 * 失败模式：N/A。
 * 质量属性：FR-28、MNT-01。
 */
import type { KnowledgeBaseSummaryDto } from "./knowledge-bases";
import type { AppliesTo, QueryContext } from "./applicability";
import type {
  KnowledgeBasePageQualityDto,
  KnowledgeBaseRelatedPageDto,
  SlicePaginationDto,
} from "./kb-dto";
import type { DocumentSourceMeta, DocumentSourceType } from "../contracts/ports";

export type { KnowledgeBaseSummaryDto } from "./knowledge-bases";
export type {
  KnowledgeBaseDocumentChunkDto,
  KnowledgeBaseDocumentDetailDto,
  KnowledgeBasePageQualityDimensionDto,
  KnowledgeBasePageQualityDto,
  KnowledgeBasePageQualityHintDto,
  KnowledgeBaseQualityDimensionDto,
  KnowledgeBaseRelatedPageDto,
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

export interface SearchWikiItemDto {
  pageId: string;
  title: string;
  type: PageTypeDto;
  summary: string;
  score: number;
  /** 页面归属知识库（Host 归一化推断）；旧 Host 可缺省。 */
  kbId?: string;
  /** 页面声明的适用性（v0.19.0）；旧 Host 可缺省。 */
  appliesTo?: AppliesTo;
  /** 查询上下文与页面 appliesTo 不匹配时的软降权提示（v0.19.0）；旧 Host 可缺省。 */
  applicabilityMismatch?: boolean;
  applicabilityReasons?: string[];
}
/** 统一检索的 Wiki 过滤条件（v0.19.0）：类型、查询时点与显式上下文；仅作用于页面命中。 */
export interface SearchWikiFilters {
  pageType?: PageTypeDto;
  asOf?: string;
  queryContext?: QueryContext;
}
/** 证据检索分页（候选窗口有界，不返回精确总数）：客户端据此显示上一页/下一页。 */
export interface SearchPaginationDto {
  page: number;
  pageSize: number;
  hasPrev: boolean;
  hasNext: boolean;
}

export interface SearchResultDto {
  items: SearchItemDto[];
  truncated: boolean;
  degradedReasons: string[];
  /** Wiki 页面命中（v0.14.0 起统一检索返回）；旧 Host 缺省时客户端仅展示证据。 */
  wikiItems?: SearchWikiItemDto[];
  wikiTotal?: number;
  /** 本次页面命中实际生效的查询上下文/时点（v0.19.0）；旧 Host 可缺省。 */
  wikiQueryContext?: QueryContext;
  wikiAsOf?: string;
  /** 被 as-of/有效期/取代关系硬过滤的页面 ID（v0.19.0）；旧 Host 可缺省。 */
  wikiIneligiblePageIds?: string[];
  /** 证据结果分页（v0.14.0）；旧 Host 缺省时隐藏分页控件。 */
  pagination?: SearchPaginationDto;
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
  /** 本次实际注入的页面元数据（v0.14.0；仅 ID + 归属知识库，不含正文）。 */
  injectedPages?: Array<{ pageId: string; kbId?: string }>;
  /** 本次实际注入的证据片段元数据（v0.14.0；仅 docId/chunkId + 归属知识库，不含正文）。 */
  injectedEvidence?: Array<{ docId: string; chunkId: number; kbId?: string }>;
}

export interface RecallTraceDto {
  items: RecallTraceItem[];
  /** 服务端分页元数据（v0.14.0；旧 Host 缺省时隐藏分页控件）。 */
  pagination?: SlicePaginationDto;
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
  /** 服务端分页元数据（v0.14.0；旧 Host 缺省时隐藏分页控件）。 */
  pagination?: SlicePaginationDto;
}

import type { StorageStatusDto } from "./storage-dto";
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
    /**
     * 仅声明、无法内省证实的事件能力（preStep/sessionEvent）。
     * 宿主 ctx.on 对任意事件名都注册成功，故这两项只能靠运行期派发证明。旧 Host 可缺省。
     */
    assumed?: string[];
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
  /**
   * 事件接线实况（ANIC-69）：证明 agent/pre-step 与 session/event 是否真的被宿主派发。
   * 未接线时召回/捕获静默失效且 caps 仍可能全绿，故单独暴露。旧 Host 可缺省。
   */
  wiring?: {
    recallWired: boolean;
    captureWired: boolean;
    preStepSeen: number;
    firstPreStepAt: string | null;
    firstSessionEventAt: string | null;
  };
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
  /** 已归档（软删除，不参与检索/召回/质量统计；v0.16.0 FR-88，旧 Host 可缺省）。 */
  archived?: boolean;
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
  /** 分类计数（v0.14.0）：按页面类型与文档来源类型统计当前知识库全量条目。 */
  classification?: {
    pagesByType: Record<string, number>;
    documentsBySourceType: Record<string, number>;
  };
  /** 知识流转阶段汇总（v0.14.0）：入库文档/片段、编译页面、待审提案等计数与阶段状态。 */
  flow?: {
    documents: number;
    chunks: number;
    pages: number;
    pendingProposals: number;
    totalProposals: number;
  };
}

/** 知识库详情分类筛选参数（v0.14.0；缺省表示不过滤）。 */
export interface KnowledgeBaseDetailFilters {
  pageType?: string;
  documentSourceType?: string;
  /** 页面/文档清单关键词（v0.15.0，FR-87）：多词空格分词 AND，匹配标题/ID/摘要或来源名；不影响全量分类计数。 */
  keyword?: string;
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
  /** 引用当前页面的同库页面（v0.15.0，FR-86，最多 20 条）；旧 Host 缺省时客户端隐藏该区块。 */
  backlinks?: KnowledgeBaseRelatedPageDto[];
  /** 页面适用性/有效期元数据（只读展示；旧 Host 可缺省）。 */
  appliesTo?: AppliesTo;
  validFrom?: string;
  validUntil?: string;
  supersededBy?: string;
  /** 已归档（软删除，可经 awiki_lifecycle 恢复；v0.16.0 FR-88，旧 Host 可缺省）。 */
  archived?: boolean;
  /** 单页质量诊断（v0.17.0 FR-90）：与健康质量统计同源；归档/被取代页及旧 Host 缺省。 */
  quality?: KnowledgeBasePageQualityDto;
}

// 设置/模型/反馈 DTO 已迁至 shared/settings-dto（控制本文件规模）；此处再导出保持既有导入不变。
export type {
  CaptureModeSetting,
  FeedbackListDto,
  FeedbackRecordDto,
  FeedbackRequestDto,
  FeedbackResultDto,
  ModelCurrentDto,
  ModelConfigDto,
  ModelFailureDto,
  ModelGroupDto,
  ModelModeSetting,
  ModelOptionDto,
  ModelReasoningEffortDto,
  ModelSettingsDto,
  ModelSourceSetting,
  ModelSwitchRequestDto,
  ModelSwitchResultDto,
  RecallRouteSetting,
  SettingsConfigDto,
  SettingsDto,
  SettingsPatchDto,
} from "./settings-dto";

export type {
  HealthBaselineDriftDto,
  HealthBaselineStateDto,
  HealthConflictDto,
  HealthConflictKindDto,
  HealthMissingApplicabilityDto,
  HealthOverviewDto,
  HealthQualityDimensionDto,
  HealthQualityDto,
  HealthQualityGradeDto,
  HealthQualityLowPageDto,
  HealthQualityOverallGradeDto,
  HealthStaleDto,
  HealthStaleReasonDto,
} from "./health-dto";

// UI 路由表与错误信封已迁至 shared/ui-routes（控制本文件规模）；此处再导出保持既有导入不变。
export {
  UI_ROUTES,
  type UiApiErrorDto,
  type UiReadRoute,
  type UiRoute,
  type UiWriteRoute,
} from "./ui-routes";
