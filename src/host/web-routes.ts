/**
 * Web UI API 路由（/api/anic-wiki/*）：读取知识库视图 + 受控写入设置/模型/反馈。
 * 职责：GET/HEAD status/search/recall/proposals/kb/settings/feedback；POST config/model/feedback（同源头、JSON 上限、白名单校验）。
 * 边界：内容写入/审批/删除仍不暴露；Origin/second-site 跨站拒绝；写入要求自定义头；错误统一 JSON（不含栈/绝对路径）。
 * 失败模式：服务缺失 503；未知子路由 404；方法不符 405；跨站 403；过大请求体 413。
 * 质量属性：SEC-01/03、OBS-05、COMPAT-02、EXT-03、FR-28、FR-31。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  MAX_QUERY_CHARS,
  ROUTE_PREFIX,
  UI_MAX_PROPOSALS,
  UI_MAX_RECALL_TRACES,
  UI_MAX_SEARCH_RESULTS,
} from "../contracts/constants";
import type {
  FeedbackListDto,
  FeedbackResultDto,
  HealthOverviewDto,
  KnowledgeBaseDetailDto,
  KnowledgeBasePageDetailDto,
  ModelSwitchResultDto,
  ProposalDto,
  RecallTraceDto,
  SearchResultDto,
  SettingsDto,
  StatusDto,
} from "../shared/dto";
import { normalizeRoutePrefix, parseIntParam } from "../shared/ui-api";
import {
  WRITE_BODY_MAX_BYTES,
  WRITE_REQUEST_HEADER,
  WRITE_REQUEST_HEADER_VALUE,
} from "../shared/settings";
import { BUILTIN_KNOWLEDGE_BASES, normalizeKnowledgeBaseId } from "../shared/knowledge-bases";
import { isDocumentSourceType } from "../shared/document-source";
import type { DocumentSourceType } from "../contracts/ports";
import { header, readJsonBody } from "./web-body";

export interface UiDataServices {
  status(): Promise<StatusDto>;
  search(
    query: string,
    limit: number,
    kb?: string,
    sourceType?: DocumentSourceType,
  ): Promise<SearchResultDto>;
  recall(limit: number): Promise<RecallTraceDto>;
  proposals(limit: number): Promise<ProposalDto>;
  /** 单知识库详情（页面/文档清单，不暴露本地路径）；缺失时返回 503。 */
  kb?(kbId: string, limit: number): Promise<KnowledgeBaseDetailDto>;
  /** 单页只读正文（/kb/page?kb=&pageId=）；缺失时返回 503。 */
  kbPage?(kbId: string, pageId: string): Promise<KnowledgeBasePageDetailDto>;
  /** 健康巡检只读总览（/health?kb=，缺省/all=全部）；缺失时返回 503 health_unavailable。 */
  health?(kbId?: string): Promise<HealthOverviewDto>;
  /** 生效配置 + 模型目录/默认模型 + 可写性；缺失时返回 503。 */
  settings?(): Promise<SettingsDto>;
  /** 受控配置写入：body 为 { expectedRevision, patch }，委派宿主 settings 服务。 */
  updateConfig?(body: unknown): Promise<SettingsDto>;
  /** 默认模型切换：body 为 { provider, model, reasoningEffort? }，委派宿主 agentDefaultModel。 */
  switchModel?(body: unknown): Promise<ModelSwitchResultDto>;
  /** 知识治理反馈：只记录 noteHash，不保存原文。 */
  feedback?(body: unknown): Promise<FeedbackResultDto>;
  /** 最近反馈历史（只读，不含说明原文）；缺失时 GET /feedback 返回 503。 */
  listFeedback?(limit: number): Promise<FeedbackListDto>;
}

export type UiHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  peer?: unknown,
) => Promise<void>;
const SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Type": "application/json; charset=utf-8",
};
const WRITE_ROUTES = new Set(["/config", "/model", "/feedback"]);

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headOnly = false,
  extraHeaders: Record<string, string> = {},
): void {
  const text = JSON.stringify(body);
  res.statusCode = status;
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
  res.end(headOnly ? "" : text);
}
export function isCrossSite(req: IncomingMessage): boolean {
  const site = header(req, "sec-fetch-site").trim().toLowerCase();
  if (site && site !== "same-origin" && site !== "none") return true;
  const origin = header(req, "origin").trim();
  if (origin) {
    if (origin === "null" || origin.endsWith("/")) return true;
    const host = header(req, "host").trim();
    if (!host || /[@/\s]/.test(host)) return true;
    try {
      const originUrl = new URL(origin);
      if (originUrl.protocol !== "http:" && originUrl.protocol !== "https:") return true;
      if (originUrl.username || originUrl.password) return true;
      if (originUrl.pathname !== "/" || originUrl.search || originUrl.hash) return true;
      const hostUrl = new URL(`${originUrl.protocol}//${host}`);
      if (hostUrl.host.toLowerCase() !== originUrl.host.toLowerCase()) return true;
    } catch {
      return true;
    }
  }
  return false;
}
function errorCode(err: unknown): string {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[a-z][a-z0-9_]{1,63}$/.test(code) ? code : "unavailable";
}

const KNOWN_ERROR_STATUS: Readonly<Record<string, number>> = {
  unknown_kb: 400,
  invalid_page_id: 400,
  page_not_found: 404,
  kb_in_use: 400,
  invalid_patch: 400,
  bad_request: 400,
  invalid_body: 400,
  invalid_json: 400,
  empty_body: 400,
  empty_patch: 400,
  settings_rejected: 400,
  settings_readonly: 403,
  settings_conflict: 409,
  model_unknown: 400,
  model_switch_unavailable: 503,
  model_unavailable: 503,
  settings_unavailable: 503,
  feedback_unavailable: 503,
  health_unavailable: 503,
};
function mapErrorStatus(err: unknown): number {
  const code = errorCode(err);
  const mapped = KNOWN_ERROR_STATUS[code];
  if (mapped !== undefined) return mapped;
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599) {
    return status;
  }
  if (code === "AW_BAD_REQUEST") return 400;
  if (code === "AW_NOT_FOUND") return 404;
  return 503;
}
export function createUiHandler(
  services: UiDataServices,
  enabled: () => boolean = () => true,
  routePrefix: string = ROUTE_PREFIX,
  knownKbIds: () => readonly string[] = () => BUILTIN_KNOWLEDGE_BASES.map((kb) => kb.id),
): UiHandler {
  const prefix = normalizeRoutePrefix(routePrefix) ?? ROUTE_PREFIX;
  const readKnownKbIds = (): readonly string[] => {
    try {
      const known = knownKbIds();
      if (known.length > 0) return known;
    } catch {
      /* 回退内置三类 */
    }
    return BUILTIN_KNOWLEDGE_BASES.map((item) => item.id);
  };
  const parseKnownKb = (raw: string): { specified: boolean; kb?: string; invalid?: boolean } => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase() === "all") return { specified: false };
    const normalized = normalizeKnowledgeBaseId(trimmed);
    if (!normalized || !readKnownKbIds().includes(normalized))
      return { specified: true, invalid: true };
    return { specified: true, kb: normalized };
  };

  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = (req.method ?? "GET").toUpperCase();
    const headOnly = method === "HEAD";
    if (isCrossSite(req)) {
      sendJson(res, 403, { error: "forbidden_origin" }, headOnly);
      return;
    }
    if (!enabled()) {
      sendJson(res, 404, { error: "not_found" }, headOnly);
      return;
    }
    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://localhost");
    } catch {
      sendJson(res, 400, { error: "bad_url" }, headOnly);
      return;
    }
    const sub = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : "";
    if (sub === "" || sub === "/") {
      sendJson(res, 404, { error: "not_found" }, headOnly);
      return;
    }

    if (sub === "/feedback" && (method === "GET" || headOnly)) {
      if (!services.listFeedback) {
        sendJson(res, 503, { error: "feedback_unavailable" }, headOnly);
        return;
      }
      const limit = parseIntParam(url.searchParams.get("limit"), 20, 50);
      try {
        sendJson(res, 200, await services.listFeedback(limit), headOnly);
      } catch (err) {
        const status = mapErrorStatus(err);
        sendJson(res, status, { error: status === 503 ? "unavailable" : errorCode(err) }, headOnly);
      }
      return;
    }

    if (WRITE_ROUTES.has(sub)) {
      if (method !== "POST") {
        const allow = sub === "/feedback" ? "GET, HEAD, POST" : "POST";
        sendJson(res, 405, { error: "method_not_allowed" }, headOnly, { Allow: allow });
        return;
      }
      if (header(req, WRITE_REQUEST_HEADER).trim() !== WRITE_REQUEST_HEADER_VALUE) {
        sendJson(res, 403, { error: "forbidden_write" });
        return;
      }
      const body = await readJsonBody(req, WRITE_BODY_MAX_BYTES);
      if (!body.ok) {
        sendJson(res, body.status, { error: body.code });
        return;
      }
      try {
        if (sub === "/config") {
          if (!services.updateConfig) {
            sendJson(res, 503, { error: "settings_unavailable" });
            return;
          }
          sendJson(res, 200, await services.updateConfig(body.value));
          return;
        }
        if (sub === "/model") {
          if (!services.switchModel) {
            sendJson(res, 503, { error: "model_switch_unavailable" });
            return;
          }
          sendJson(res, 200, await services.switchModel(body.value));
          return;
        }
        if (!services.feedback) {
          sendJson(res, 503, { error: "feedback_unavailable" });
          return;
        }
        sendJson(res, 200, await services.feedback(body.value));
        return;
      } catch (err) {
        sendJson(res, mapErrorStatus(err), { error: errorCode(err) });
        return;
      }
    }
    if (method !== "GET" && !headOnly) {
      sendJson(res, 405, { error: "method_not_allowed" }, false, { Allow: "GET, HEAD" });
      return;
    }
    try {
      if (sub === "/status") {
        sendJson(res, 200, await services.status(), headOnly);
        return;
      }
      if (sub === "/search") {
        const rawQ = (url.searchParams.get("q") ?? "").trim();
        if (!rawQ) {
          sendJson(res, 400, { error: "missing_q" }, headOnly);
          return;
        }
        if (Array.from(rawQ).length > MAX_QUERY_CHARS) {
          sendJson(res, 400, { error: "q_too_long" }, headOnly);
          return;
        }
        const limit = parseIntParam(url.searchParams.get("limit"), 5, UI_MAX_SEARCH_RESULTS);
        const parsedKb = parseKnownKb(url.searchParams.get("kb") ?? "");
        if (parsedKb.invalid) {
          sendJson(res, 400, { error: "unknown_kb" }, headOnly);
          return;
        }
        const rawSourceType = (url.searchParams.get("sourceType") ?? "").trim().toLowerCase();
        if (rawSourceType && rawSourceType !== "all" && !isDocumentSourceType(rawSourceType)) {
          sendJson(res, 400, { error: "invalid_source_type" }, headOnly);
          return;
        }
        const sourceType =
          rawSourceType && rawSourceType !== "all"
            ? (rawSourceType as DocumentSourceType)
            : undefined;
        sendJson(res, 200, await services.search(rawQ, limit, parsedKb.kb, sourceType), headOnly);
        return;
      }
      if (sub === "/recall") {
        const limit = parseIntParam(url.searchParams.get("limit"), 5, UI_MAX_RECALL_TRACES);
        sendJson(res, 200, await services.recall(limit), headOnly);
        return;
      }
      if (sub === "/proposals") {
        const limit = parseIntParam(url.searchParams.get("limit"), 20, UI_MAX_PROPOSALS);
        sendJson(res, 200, await services.proposals(limit), headOnly);
        return;
      }
      if (sub === "/health") {
        const parsedKb = parseKnownKb(url.searchParams.get("kb") ?? "");
        if (parsedKb.invalid) {
          sendJson(res, 400, { error: "unknown_kb" }, headOnly);
          return;
        }
        if (!services.health) {
          sendJson(res, 503, { error: "health_unavailable" }, headOnly);
          return;
        }
        sendJson(res, 200, await services.health(parsedKb.kb), headOnly);
        return;
      }
      if (sub === "/kb/page") {
        const parsedKb = parseKnownKb(url.searchParams.get("kb") ?? "");
        if (!parsedKb.kb || parsedKb.invalid) {
          sendJson(res, 400, { error: "unknown_kb" }, headOnly);
          return;
        }
        const pageId = (url.searchParams.get("pageId") ?? "").trim();
        if (!/^[a-z0-9][a-z0-9-_]{0,63}$/.test(pageId)) {
          sendJson(res, 400, { error: "invalid_page_id" }, headOnly);
          return;
        }
        if (!services.kbPage) {
          sendJson(res, 503, { error: "unavailable" }, headOnly);
          return;
        }
        sendJson(res, 200, await services.kbPage(parsedKb.kb, pageId), headOnly);
        return;
      }
      if (sub === "/kb") {
        const parsedKb = parseKnownKb(url.searchParams.get("kb") ?? "");
        if (!parsedKb.kb || parsedKb.invalid) {
          sendJson(res, 400, { error: "unknown_kb" }, headOnly);
          return;
        }
        if (!services.kb) {
          sendJson(res, 503, { error: "unavailable" }, headOnly);
          return;
        }
        const limit = parseIntParam(url.searchParams.get("limit"), 20, 50);
        sendJson(res, 200, await services.kb(parsedKb.kb, limit), headOnly);
        return;
      }
      if (sub === "/settings") {
        if (!services.settings) {
          sendJson(res, 503, { error: "unavailable" }, headOnly);
          return;
        }
        sendJson(res, 200, await services.settings(), headOnly);
        return;
      }
      sendJson(res, 404, { error: "not_found" }, headOnly);
    } catch (err) {
      const status = mapErrorStatus(err);
      if (status === 400 || status === 404) {
        const code = errorCode(err);
        const known = KNOWN_ERROR_STATUS[code];
        const outCode =
          known === 404
            ? code
            : known === 400
              ? code
              : status === 404
                ? "not_found"
                : "bad_request";
        sendJson(res, status, { error: outCode }, headOnly);
        return;
      }
      sendJson(res, 503, { error: "unavailable" }, headOnly);
    }
  };
}

export function registerWebRoutes(
  webServer: unknown,
  handler: UiHandler,
  logger?: { warn?(m: string): void },
  routePrefix: string = ROUTE_PREFIX,
): () => void {
  const svc = webServer as { register?: (route: unknown) => unknown } | undefined;
  if (!svc || typeof svc.register !== "function") return () => undefined;
  const path = normalizeRoutePrefix(routePrefix) ?? ROUTE_PREFIX;
  try {
    const d = svc.register({ kind: "prefix", path, handler });
    return typeof d === "function" ? (d as () => void) : () => undefined;
  } catch (err) {
    logger?.warn?.(
      `anic-wiki: Web API 路由注册失败：${err instanceof Error ? err.message : String(err)}`,
    );
    return () => undefined;
  }
}
