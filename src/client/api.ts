/**
 * 客户端同源 API 访问层：读取 GET /api/anic-wiki/* 与受控写入 POST config/model/feedback。
 * 职责：拼装同源 URL、解析 JSON、把 HTTP 错误归一为 {code,fix}（不含堆栈）、type guard 校验。
 * 边界：不访问文件/存储；不拼接外部基址；写请求携带自定义头并仅发送白名单字段。
 * 失败模式：网络错误 AW_STORE_UNAVAILABLE；响应不合约 AW_INTERNAL；AbortError 原样抛出。
 * 质量属性：FR-28、FR-31、SEC-06、REL-05。
 */
import { ROUTE_PREFIX } from "../contracts/constants";
import {
  WRITE_REQUEST_HEADER,
  WRITE_REQUEST_HEADER_VALUE,
  validateFeedbackRequest,
  validateModelSwitchRequest,
} from "../shared/settings";
import {
  buildUiUrl,
  isFeedbackListDto,
  isFeedbackResultDto,
  isHealthOverviewDto,
  isKnowledgeBaseDetailDto,
  isKnowledgeBasePageDetailDto,
  isModelSwitchResultDto,
  isProposalDto,
  isRecallTraceDto,
  isSearchResultDto,
  isSettingsDto,
  isStatusDto,
  normalizeRoutePrefix,
} from "../shared/ui-api";
import type {
  FeedbackListDto,
  FeedbackRequestDto,
  FeedbackResultDto,
  HealthOverviewDto,
  KnowledgeBaseDetailDto,
  KnowledgeBasePageDetailDto,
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

export class UiApiError extends Error {
  readonly code: string;
  readonly fix: string;
  constructor(code: string, text: string, fix: string) {
    super(text);
    this.name = "UiApiError";
    this.code = code;
    this.fix = fix;
  }
}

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
  kb(kbId: string, limit: number, signal?: AbortSignal): Promise<KnowledgeBaseDetailDto>;
  kbPage(kbId: string, pageId: string, signal?: AbortSignal): Promise<KnowledgeBasePageDetailDto>;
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
  prefix: string;
}

export function resolveUiPrefix(): string {
  const g = globalThis as Record<string, unknown>;
  const runtime = g.__ANIC_WIKI_PREFIX__ ?? g.__AWIKI_ROUTE_PREFIX__;
  return normalizeRoutePrefix(runtime) ?? ROUTE_PREFIX;
}

function mapHttpError(status: number, serverError: unknown): UiApiError {
  const detail = typeof serverError === "string" ? serverError : "";
  if (status === 400) {
    if (detail === "unknown_kb")
      return new UiApiError("AW_UNKNOWN_KB", "未知的知识库", "从知识库列表中选择已注册的知识库");
    if (detail === "invalid_page_id")
      return new UiApiError("AW_BAD_REQUEST", "页面 ID 无效", "从页面清单重新选择页面");
    if (detail === "invalid_source_type")
      return new UiApiError("AW_BAD_REQUEST", "来源类型无效", "从来源类型筛选项中重新选择");
    if (detail === "kb_in_use")
      return new UiApiError(
        "AW_KB_IN_USE",
        "知识库仍被默认写入或召回范围引用",
        "同时调整默认写入与召回范围后再保存",
      );
    if (detail === "invalid_patch" || detail === "empty_patch")
      return new UiApiError(
        "AW_INVALID_PATCH",
        "配置内容未通过校验",
        "检查数值范围与知识库 ID 后重试",
      );
    if (detail === "settings_rejected")
      return new UiApiError(
        "AW_SETTINGS_REJECTED",
        "宿主拒绝了该配置修改",
        "刷新设置并检查字段取值范围",
      );
    if (detail === "model_unknown")
      return new UiApiError(
        "AW_MODEL_UNKNOWN",
        "所选模型不在宿主当前目录中",
        "刷新模型目录后重新选择",
      );
    return new UiApiError(
      "AW_BAD_REQUEST",
      `请求参数无效（${detail || "bad_request"}）`,
      "检查输入内容与范围后重试",
    );
  }
  if (status === 403) {
    if (detail === "forbidden_write")
      return new UiApiError(
        "AW_FORBIDDEN_WRITE",
        "写请求缺少同源校验头",
        "从宿主工作台页面发起设置操作",
      );
    if (detail === "settings_readonly")
      return new UiApiError(
        "AW_SETTINGS_READONLY",
        "当前宿主配置为只读",
        "通过宿主配置文件或插件设置修改",
      );
    return new UiApiError("AW_FORBIDDEN", "请求被跨站保护拒绝", "从宿主同源页面打开工作台");
  }
  if (status === 404) {
    if (detail === "page_not_found")
      return new UiApiError(
        "AW_NOT_FOUND",
        "页面不存在或不属于当前知识库",
        "刷新页面清单后重新选择",
      );
    return new UiApiError(
      "AW_NOT_FOUND",
      "接口不存在",
      "确认插件 Host 侧已启用 UI 路由（awiki_status.ui）",
    );
  }
  if (status === 405)
    return new UiApiError(
      "AW_BAD_REQUEST",
      "该接口不支持当前请求方法",
      "使用接口约定的读取或写入方法",
    );
  if (status === 409)
    return new UiApiError("AW_SETTINGS_CONFLICT", "配置已被其他窗口修改", "刷新设置后重新提交");
  if (status === 413)
    return new UiApiError(
      "AW_PAYLOAD_TOO_LARGE",
      "提交内容超过大小上限",
      "缩短说明或减少一次修改的字段",
    );
  if (status === 415)
    return new UiApiError(
      "AW_UNSUPPORTED_MEDIA_TYPE",
      "请求类型不受支持",
      "从工作台页面提交 JSON 请求",
    );
  if (status === 503) {
    if (detail === "settings_unavailable")
      return new UiApiError(
        "AW_STORE_UNAVAILABLE",
        "宿主设置服务暂不可用",
        "确认 DSH 设置服务已加载后重试",
      );
    if (detail === "health_unavailable")
      return new UiApiError(
        "AW_STORE_UNAVAILABLE",
        "健康巡检服务暂不可用",
        "确认 Host 已加载知识库巡检服务后重试",
      );
    if (detail === "model_switch_unavailable" || detail === "model_unavailable")
      return new UiApiError(
        "AW_STORE_UNAVAILABLE",
        "宿主默认模型切换暂不可用",
        "确认 DSH 模型服务与配置编辑器已加载",
      );
    return new UiApiError(
      "AW_STORE_UNAVAILABLE",
      "知识库服务暂时不可用",
      "查看 awiki_status 的 degraded 与宿主日志",
    );
  }
  return new UiApiError("AW_INTERNAL", `请求失败（HTTP ${status}）`, "查看宿主日志或重试");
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
    kb: (kbId, limit, signal) => get("kb", { kb: kbId, limit }, isKnowledgeBaseDetailDto, signal),
    kbPage: (kbId, pageId, signal) =>
      get("kbPage", { kb: kbId, pageId }, isKnowledgeBasePageDetailDto, signal),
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
  };
}
