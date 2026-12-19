/**
 * 只读 Web UI API 路由（/api/anic-wiki/*），仅供工作台使用。
 * 职责：GET/HEAD 查询 status/search/recall/proposals，输出 dto.ts 紧凑 JSON，带 Cache-Control: no-store。
 * 边界：严格只读；Origin/second-site 跨站拒绝；白名单参数；错误统一 JSON（不含栈/绝对路径）。
 * 失败模式：服务缺失 503；未知子路由 404；非 GET/HEAD 405；跨站 403。
 * 质量属性：SEC-01/03、OBS-05、COMPAT-02、EXT-03。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  MAX_QUERY_CHARS,
  ROUTE_PREFIX,
  UI_MAX_PROPOSALS,
  UI_MAX_RECALL_TRACES,
  UI_MAX_SEARCH_RESULTS,
} from "../contracts/constants";
import type { ProposalDto, RecallTraceDto, SearchResultDto, StatusDto } from "../shared/dto";
import { normalizeRoutePrefix, parseIntParam } from "../shared/ui-api";
import { BUILTIN_KNOWLEDGE_BASES, normalizeKnowledgeBaseId } from "../shared/knowledge-bases";

export interface UiDataServices {
  status(): Promise<StatusDto>;
  search(query: string, limit: number, kb?: string): Promise<SearchResultDto>;
  recall(limit: number): Promise<RecallTraceDto>;
  proposals(limit: number): Promise<ProposalDto>;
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

function sendJson(res: ServerResponse, status: number, body: unknown, headOnly = false): void {
  const text = JSON.stringify(body);
  res.statusCode = status;
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
  res.end(headOnly ? "" : text);
}

function header(req: IncomingMessage, name: string): string {
  const v = req.headers[name];
  if (Array.isArray(v)) return v[0] ?? "";
  return typeof v === "string" ? v : "";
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

export function createUiHandler(
  services: UiDataServices,
  enabled: () => boolean = () => true,
  routePrefix: string = ROUTE_PREFIX,
  knownKbIds: () => readonly string[] = () => BUILTIN_KNOWLEDGE_BASES.map((kb) => kb.id),
): UiHandler {
  const prefix = normalizeRoutePrefix(routePrefix) ?? ROUTE_PREFIX;
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const method = (req.method ?? "GET").toUpperCase();
    const headOnly = method === "HEAD";
    if (method !== "GET" && !headOnly) {
      sendJson(res, 405, { error: "method_not_allowed" });
      return;
    }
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
        const rawKb = (url.searchParams.get("kb") ?? "").trim();
        let kb: string | undefined;
        if (rawKb && rawKb.toLowerCase() !== "all") {
          const normalized = normalizeKnowledgeBaseId(rawKb);
          let known: readonly string[] = [];
          try {
            known = knownKbIds();
          } catch {
            known = BUILTIN_KNOWLEDGE_BASES.map((item) => item.id);
          }
          if (!normalized || !known.includes(normalized)) {
            sendJson(res, 400, { error: "unknown_kb" }, headOnly);
            return;
          }
          kb = normalized;
        }
        sendJson(res, 200, await services.search(rawQ, limit, kb), headOnly);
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
      sendJson(res, 404, { error: "not_found" }, headOnly);
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === "AW_BAD_REQUEST") {
        sendJson(res, 400, { error: "bad_request" }, headOnly);
        return;
      }
      if (code === "AW_NOT_FOUND") {
        sendJson(res, 404, { error: "not_found" }, headOnly);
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
      `anic-wiki: 只读 Web 路由注册失败：${err instanceof Error ? err.message : String(err)}`,
    );
    return () => undefined;
  }
}
