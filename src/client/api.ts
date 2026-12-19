/**
 * 客户端只读 API 访问层：仅相对路径 GET /api/anic-wiki/*，带 abort 与 type guard 校验。
 * 职责：拼装同源 URL、解析 JSON、把 HTTP 错误归一为 {code,fix}（不含堆栈）。
 * 边界：不访问文件/存储；不拼接外部基址；不写入任何状态。
 * 失败模式：网络错误 AW_STORE_UNAVAILABLE；响应不合约 AW_INTERNAL；AbortError 原样抛出。
 * 质量属性：FR-28、SEC-06、REL-05。
 */
import { ROUTE_PREFIX } from "../contracts/constants";
import {
  buildUiUrl,
  isProposalDto,
  isRecallTraceDto,
  isSearchResultDto,
  isStatusDto,
  normalizeRoutePrefix,
} from "../shared/ui-api";
import type { ProposalDto, RecallTraceDto, SearchResultDto, StatusDto } from "../shared/dto";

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
  search(query: string, limit: number, signal?: AbortSignal, kb?: string): Promise<SearchResultDto>;
  recall(limit: number, signal?: AbortSignal): Promise<RecallTraceDto>;
  proposals(limit: number, signal?: AbortSignal): Promise<ProposalDto>;
  prefix: string;
}

export function resolveUiPrefix(): string {
  const g = globalThis as Record<string, unknown>;
  const runtime = g.__ANIC_WIKI_PREFIX__ ?? g.__AWIKI_ROUTE_PREFIX__;
  return normalizeRoutePrefix(runtime) ?? ROUTE_PREFIX;
}

function mapHttpError(status: number, serverError: unknown): UiApiError {
  const detail = typeof serverError === "string" ? serverError : "";
  if (status === 400)
    return new UiApiError(
      "AW_BAD_REQUEST",
      `请求参数无效（${detail || "bad_request"}）`,
      "检查查询内容与 limit 后重试",
    );
  if (status === 403)
    return new UiApiError("AW_FORBIDDEN", "请求被跨站保护拒绝", "从宿主同源页面打开工作台");
  if (status === 404)
    return new UiApiError(
      "AW_NOT_FOUND",
      "只读接口不存在",
      "确认插件 Host 侧已启用 UI 路由（awiki_status.ui）",
    );
  if (status === 405)
    return new UiApiError("AW_BAD_REQUEST", "工作台只支持只读 GET 请求", "不要提交写入请求");
  if (status === 503)
    return new UiApiError(
      "AW_STORE_UNAVAILABLE",
      "知识库服务暂时不可用",
      "查看 awiki_status 的 degraded 与宿主日志",
    );
  return new UiApiError("AW_INTERNAL", `请求失败（HTTP ${status}）`, "查看宿主日志或重试");
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

async function getJson<T>(
  url: string,
  guard: (v: unknown) => v is T,
  fetcher: UiFetcher,
  signal?: AbortSignal,
): Promise<T> {
  let res: Response;
  try {
    res = await fetcher(url, {
      method: "GET",
      headers: { Accept: "application/json" },
      credentials: "same-origin",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    if (isAbortError(err) || signal?.aborted) throw err;
    throw new UiApiError(
      "AW_STORE_UNAVAILABLE",
      "无法连接宿主只读接口",
      "确认 DSH Host 正在运行且已加载 anic-wiki",
    );
  }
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

/** 创建只读 API 客户端；fetcher 仅用于测试注入，生产默认 window.fetch。 */
export function createUiApi(prefix: string = resolveUiPrefix(), fetcher?: UiFetcher): UiApi {
  const safePrefix = normalizeRoutePrefix(prefix) ?? ROUTE_PREFIX;
  const doFetch: UiFetcher = fetcher ?? ((input, init) => fetch(input, init));
  return {
    prefix: safePrefix,
    status: (signal) => getJson(buildUiUrl(safePrefix, "status"), isStatusDto, doFetch, signal),
    search: (query, limit, signal, kb) =>
      getJson(
        buildUiUrl(safePrefix, "search", { q: query, limit, ...(kb ? { kb } : {}) }),
        isSearchResultDto,
        doFetch,
        signal,
      ),
    recall: (limit, signal) =>
      getJson(buildUiUrl(safePrefix, "recall", { limit }), isRecallTraceDto, doFetch, signal),
    proposals: (limit, signal) =>
      getJson(buildUiUrl(safePrefix, "proposals", { limit }), isProposalDto, doFetch, signal),
  };
}
