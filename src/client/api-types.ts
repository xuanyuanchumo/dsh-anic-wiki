/**
 * 客户端同源 API 合约类型：UiFetcher 与 UiApi 方法签名。
 * 边界：仅类型声明，无运行时代码；供 UI/API 装配层与测试注入复用。
 * 质量属性：FR-28、COMPAT-02、MNT-01。
 */
import type {
  FeedbackListDto,
  FeedbackRequestDto,
  FeedbackResultDto,
  HealthOverviewDto,
  KnowledgeBaseDetailDto,
  KnowledgeBaseDetailFilters,
  KnowledgeBaseDocumentDetailDto,
  KnowledgeBasePageDetailDto,
  KnowledgeBaseStudyRequestDto,
  KnowledgeBaseStudyResultDto,
  ModelSwitchRequestDto,
  ModelSwitchResultDto,
  ProposalDto,
  RecallTraceDto,
  SearchResultDto,
  SettingsDto,
  SettingsPatchDto,
  StatusDto,
} from "../shared/dto";
import type { DocumentSourceType } from "../shared/document-source";
import type {
  CompileOverviewDto,
  CompilePreviewDto,
  CompilePreviewRequestDto,
  PackActionRequestDto,
  PacksDto,
  ProposalDetailDto,
} from "../shared/ops-dto";
import type {
  MaintenanceAction,
  MaintenanceDto,
  MaintenanceRunDto,
} from "../shared/maintenance-dto";

export type UiFetcher = (input: string, init?: RequestInit) => Promise<Response>;

/** 统一检索的显式适用性上下文（v0.20.0，FR-93）：仅作用于 Wiki 页面命中。 */
export interface SearchContextFilters {
  language?: string;
  version?: string;
  environment?: string;
  asOf?: string;
}

export interface UiApi {
  status(signal?: AbortSignal): Promise<StatusDto>;
  search(
    query: string,
    limit: number,
    signal?: AbortSignal,
    kb?: string,
    sourceType?: DocumentSourceType,
    page?: number,
    pageType?: string,
    context?: SearchContextFilters,
  ): Promise<SearchResultDto>;
  recall(
    limit: number,
    signal?: AbortSignal,
    page?: number,
    filters?: { route?: string; kb?: string },
  ): Promise<RecallTraceDto>;
  proposals(
    limit: number,
    signal?: AbortSignal,
    page?: number,
    filters?: { status?: string; kind?: string; kb?: string },
  ): Promise<ProposalDto>;
  kb(
    kbId: string,
    limit: number,
    signal?: AbortSignal,
    page?: number,
    docPage?: number,
    filters?: KnowledgeBaseDetailFilters,
  ): Promise<KnowledgeBaseDetailDto>;
  kbPage(kbId: string, pageId: string, signal?: AbortSignal): Promise<KnowledgeBasePageDetailDto>;
  kbDocument(
    kbId: string,
    docId: string,
    page: number,
    limit: number,
    signal?: AbortSignal,
    focusChunkId?: number,
  ): Promise<KnowledgeBaseDocumentDetailDto>;
  kbStudy(
    input: KnowledgeBaseStudyRequestDto,
    signal?: AbortSignal,
  ): Promise<KnowledgeBaseStudyResultDto>;
  health(kbId: string | undefined, signal?: AbortSignal): Promise<HealthOverviewDto>;
  settings(signal?: AbortSignal): Promise<SettingsDto>;
  updateConfig(
    expectedRevision: number,
    patch: SettingsPatchDto,
    signal?: AbortSignal,
  ): Promise<SettingsDto>;
  switchModel(input: ModelSwitchRequestDto, signal?: AbortSignal): Promise<ModelSwitchResultDto>;
  feedback(input: FeedbackRequestDto, signal?: AbortSignal): Promise<FeedbackResultDto>;
  feedbackHistory(limit: number, signal?: AbortSignal): Promise<FeedbackListDto>;
  proposalDetail(proposalId: string, signal?: AbortSignal): Promise<ProposalDetailDto>;
  packs(signal?: AbortSignal): Promise<PacksDto>;
  managePack(input: PackActionRequestDto, signal?: AbortSignal): Promise<PacksDto>;
  compileOverview(
    kbId?: string,
    signal?: AbortSignal,
    page?: number,
    limit?: number,
  ): Promise<CompileOverviewDto>;
  compilePreview(input: CompilePreviewRequestDto, signal?: AbortSignal): Promise<CompilePreviewDto>;
  maintenance(signal?: AbortSignal): Promise<MaintenanceDto>;
  runMaintenance(action: MaintenanceAction, signal?: AbortSignal): Promise<MaintenanceRunDto>;
  prefix: string;
}
