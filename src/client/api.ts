/**
 * 客户端同源 API 访问层：读取 GET /api/anic-wiki/* 与受控写入 POST config/model/feedback。
 * 职责：拼装同源 URL、解析 JSON、把 HTTP 错误归一为 {code,fix}（不含堆栈）、type guard 校验。
 * 边界：不访问文件/存储；不拼接外部基址；写请求携带自定义头并仅发送白名单字段。
 * 失败模式：网络错误 AW_STORE_UNAVAILABLE；响应不合约 AW_INTERNAL；AbortError 原样抛出。
 * 质量属性：FR-28、FR-31、SEC-06、REL-05。
 */
import { ROUTE_PREFIX } from "../contracts/constants";
import {
  isCompileOverviewDto,
  isCompilePreviewDto,
  isPacksDto,
  isProposalDetailDto,
  isValidProposalIdParam,
  validateCompilePreviewRequest,
  validatePackActionRequest,
} from "../shared/ops-dto";
import {
  isMaintenanceDto,
  isMaintenanceRunDto,
  validateMaintenanceRequest,
  type MaintenanceAction,
  type MaintenanceDto,
  type MaintenanceRunDto,
} from "../shared/maintenance-dto";
import {
  WRITE_REQUEST_HEADER,
  WRITE_REQUEST_HEADER_VALUE,
  validateFeedbackRequest,
  validateModelSwitchRequest,
} from "../shared/settings";
import {
  buildSubUiUrl,
  buildUiUrl,
  isFeedbackListDto,
  isFeedbackResultDto,
  isHealthOverviewDto,
  isKnowledgeBaseDetailDto,
  isKnowledgeBaseDocumentDetailDto,
  isKnowledgeBasePageDetailDto,
  isKnowledgeBaseStudyResultDto,
  isModelSwitchResultDto,
  isProposalDto,
  isRecallTraceDto,
  isSearchResultDto,
  isSettingsDto,
  isStatusDto,
  normalizeRoutePrefix,
} from "../shared/ui-api";
import { validateKnowledgeBaseStudyRequest } from "../shared/kb-study";
import type {
  FeedbackListDto,
  FeedbackRequestDto,
  FeedbackResultDto,
  HealthOverviewDto,
  KnowledgeBaseDetailDto,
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

import { mapHttpError, UiApiError } from "./api-errors";

export { UiApiError } from "./api-errors";

export type UiFetcher = (input: string, init?: RequestInit) => Promise<Response>;

export interface UiApi {
  status(signal?: AbortSignal): Promise<StatusDto>;
  search(
    query: string,
    limit: number,
    signal?: AbortSignal,
    kb?: string,
    sourceType?: DocumentSourceType,
  ): Promise<SearchResultDto>;
  recall(limit: number, signal?: AbortSignal): Promise<RecallTraceDto>;
  proposals(limit: number, signal?: AbortSignal): Promise<ProposalDto>;
  kb(
    kbId: string,
    limit: number,
    signal?: AbortSignal,
    page?: number,
    docPage?: number,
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
  compileOverview(kbId?: string, signal?: AbortSignal): Promise<CompileOverviewDto>;
  compilePreview(input: CompilePreviewRequestDto, signal?: AbortSignal): Promise<CompilePreviewDto>;
  maintenance(signal?: AbortSignal): Promise<MaintenanceDto>;
  runMaintenance(action: MaintenanceAction, signal?: AbortSignal): Promise<MaintenanceRunDto>;
  prefix: string;
}

export function resolveUiPrefix(): string {
  const g = globalThis as Record<string, unknown>;
  const runtime = g.__ANIC_WIKI_PREFIX__ ?? g.__AWIKI_ROUTE_PREFIX__;
  return normalizeRoutePrefix(runtime) ?? ROUTE_PREFIX;
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

async function parseJsonResponse<T>(
  res: Response,
  guard: (v: unknown) => v is T,
  signal?: AbortSignal,
): Promise<T> {
  let body: unknown;
  try {
    body = await res.json();
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw err;
    if (!res.ok) throw mapHttpError(res.status, "");
    throw new UiApiError("AW_INTERNAL", "响应不是合法 JSON", "查看宿主日志后重试");
  }
  if (!res.ok) {
    const errorKey =
      body && typeof body === "object" ? (body as { error?: unknown }).error : undefined;
    throw mapHttpError(res.status, errorKey);
  }
  if (!guard(body)) {
    throw new UiApiError(
      "AW_INTERNAL",
      "接口响应与当前工作台版本不匹配",
      "升级或重新安装插件以匹配 Host 版本",
    );
  }
  return body;
}

async function requestJson<T>(
  url: string,
  init: RequestInit,
  guard: (v: unknown) => v is T,
  fetcher: UiFetcher,
  signal?: AbortSignal,
): Promise<T> {
  let res: Response;
  try {
    res = await fetcher(url, {
      ...init,
      headers: {
        Accept: "application/json",
        ...(init.headers as Record<string, string> | undefined),
      },
      credentials: "same-origin",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw err;
    throw new UiApiError(
      "AW_STORE_UNAVAILABLE",
      "无法连接宿主接口",
      "确认 DSH Host 正在运行且已加载 anic-wiki",
    );
  }
  return parseJsonResponse(res, guard, signal);
}

/** 创建同源 API 客户端；fetcher 仅用于测试注入，生产默认 window.fetch。 */
export function createUiApi(prefix: string = resolveUiPrefix(), fetcher?: UiFetcher): UiApi {
  const safePrefix = normalizeRoutePrefix(prefix) ?? ROUTE_PREFIX;
  const doFetch: UiFetcher = fetcher ?? ((input, init) => fetch(input, init));
  const get = <T>(
    route: Parameters<typeof buildUiUrl>[1],
    params: Record<string, string | number | undefined>,
    guard: (v: unknown) => v is T,
    signal?: AbortSignal,
  ): Promise<T> =>
    requestJson(buildUiUrl(safePrefix, route, params), { method: "GET" }, guard, doFetch, signal);
  const post = <T>(
    route: Parameters<typeof buildUiUrl>[1],
    body: unknown,
    guard: (v: unknown) => v is T,
    signal?: AbortSignal,
  ): Promise<T> =>
    requestJson(
      buildUiUrl(safePrefix, route),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [WRITE_REQUEST_HEADER]: WRITE_REQUEST_HEADER_VALUE,
        },
        body: JSON.stringify(body),
      },
      guard,
      doFetch,
      signal,
    );
  const getSub = <T>(
    subPath: string,
    params: Record<string, string | number | undefined>,
    guard: (v: unknown) => v is T,
    signal?: AbortSignal,
  ): Promise<T> =>
    requestJson(
      buildSubUiUrl(safePrefix, subPath, params),
      { method: "GET" },
      guard,
      doFetch,
      signal,
    );
  const postSub = <T>(
    subPath: string,
    body: unknown,
    guard: (v: unknown) => v is T,
    signal?: AbortSignal,
  ): Promise<T> =>
    requestJson(
      buildSubUiUrl(safePrefix, subPath),
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [WRITE_REQUEST_HEADER]: WRITE_REQUEST_HEADER_VALUE,
        },
        body: JSON.stringify(body),
      },
      guard,
      doFetch,
      signal,
    );
  return {
    prefix: safePrefix,
    status: (signal) => get("status", {}, isStatusDto, signal),
    search: (query, limit, signal, kb, sourceType) =>
      get(
        "search",
        { q: query, limit, ...(kb ? { kb } : {}), ...(sourceType ? { sourceType } : {}) },
        isSearchResultDto,
        signal,
      ),
    recall: (limit, signal) => get("recall", { limit }, isRecallTraceDto, signal),
    proposals: (limit, signal) => get("proposals", { limit }, isProposalDto, signal),
    kb: (kbId, limit, signal, page, docPage) =>
      get(
        "kb",
        {
          kb: kbId,
          limit,
          ...(page !== undefined ? { page } : {}),
          ...(docPage !== undefined ? { docPage } : {}),
        },
        isKnowledgeBaseDetailDto,
        signal,
      ),
    kbPage: (kbId, pageId, signal) =>
      get("kbPage", { kb: kbId, pageId }, isKnowledgeBasePageDetailDto, signal),
    kbDocument: (kbId, docId, page, limit, signal, focusChunkId) =>
      get(
        "kbDocument",
        {
          kb: kbId,
          docId,
          page,
          limit,
          ...(focusChunkId !== undefined ? { chunkId: focusChunkId } : {}),
        },
        isKnowledgeBaseDocumentDetailDto,
        signal,
      ),
    kbStudy: (input, signal) => {
      const parsed = validateKnowledgeBaseStudyRequest(input);
      if (!parsed.ok) {
        return Promise.reject(
          new UiApiError(
            "AW_BAD_REQUEST",
            "学习辅助请求无效",
            "从页面或文档的阅读器发起总结、出题或提问",
          ),
        );
      }
      return post("kbStudy", parsed.value, isKnowledgeBaseStudyResultDto, signal);
    },
    health: (kbId, signal) => get("health", kbId ? { kb: kbId } : {}, isHealthOverviewDto, signal),
    settings: (signal) => get("settings", {}, isSettingsDto, signal),
    updateConfig: (expectedRevision, patch, signal) =>
      post("config", { expectedRevision, patch }, isSettingsDto, signal),
    switchModel: (input, signal) => {
      const parsed = validateModelSwitchRequest(input);
      if (!parsed.ok) {
        return Promise.reject(
          new UiApiError("AW_BAD_REQUEST", "模型参数无效", "从模型目录中选择可用模型"),
        );
      }
      return post("model", parsed.value, isModelSwitchResultDto, signal);
    },
    feedback: (input, signal) => {
      const parsed = validateFeedbackRequest(input);
      if (!parsed.ok) {
        return Promise.reject(
          new UiApiError(
            "AW_BAD_REQUEST",
            "反馈内容未通过校验",
            "检查反馈类型、目标 ID 与说明长度",
          ),
        );
      }
      return post("feedback", parsed.value, isFeedbackResultDto, signal);
    },
    feedbackHistory: (limit, signal) => get("feedback", { limit }, isFeedbackListDto, signal),
    proposalDetail: (proposalId, signal) => {
      const trimmed = proposalId.trim();
      if (!isValidProposalIdParam(trimmed)) {
        return Promise.reject(
          new UiApiError("AW_BAD_REQUEST", "提案 ID 非法", "从提案列表选择条目后重试"),
        );
      }
      return getSub("/proposal", { proposalId: trimmed }, isProposalDetailDto, signal);
    },
    packs: (signal) => getSub("/packs", {}, isPacksDto, signal),
    managePack: (input, signal) => {
      const parsed = validatePackActionRequest(input);
      if (!parsed.ok || !parsed.value) {
        return Promise.reject(
          new UiApiError("AW_BAD_REQUEST", "知识包操作参数无效", "刷新知识包列表后重试"),
        );
      }
      return postSub("/packs", parsed.value, isPacksDto, signal);
    },
    compileOverview: (kbId, signal) =>
      getSub("/compile", kbId ? { kb: kbId } : {}, isCompileOverviewDto, signal),
    compilePreview: (input, signal) => {
      const parsed = validateCompilePreviewRequest(input);
      if (!parsed.ok || !parsed.value) {
        return Promise.reject(
          new UiApiError("AW_BAD_REQUEST", "编译预览请求无效", "检查来源、摘要与字段长度"),
        );
      }
      return postSub("/compile/preview", parsed.value, isCompilePreviewDto, signal);
    },
    maintenance: (signal) => getSub("/maintenance", {}, isMaintenanceDto, signal),
    runMaintenance: (action, signal) => {
      const parsed = validateMaintenanceRequest({ action });
      if (!parsed.ok || !parsed.value) {
        return Promise.reject(
          new UiApiError(
            "AW_BAD_REQUEST",
            "维护操作参数无效",
            "仅支持重建索引、提交、同步或导出备份",
          ),
        );
      }
      return postSub("/maintenance", parsed.value, isMaintenanceRunDto, signal);
    },
  };
}
