/**
 * Web UI 路由 HTTP 支撑：安全响应头、JSON 输出、跨站来源校验与请求关闭中止信号。
 * 边界：不解析业务路由、不访问存储；仅处理 Node HTTP 请求/响应。
 * 质量属性：SEC-01/03、OBS-05、MNT-01。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { header } from "./web-body";

export type SendJson = (
  res: ServerResponse,
  status: number,
  body: unknown,
  headOnly?: boolean,
  extraHeaders?: Record<string, string>,
) => void;

const SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Type": "application/json; charset=utf-8",
};

export function sendJson(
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

export function createRequestAbort(res: ServerResponse): {
  signal?: AbortSignal;
  cleanup: () => void;
} {
  if (typeof res.on !== "function") return { cleanup: () => undefined };
  const controller = new AbortController();
  const onClose = (): void => {
    if (!res.writableEnded) controller.abort();
  };
  res.on("close", onClose);
  return {
    signal: controller.signal,
    cleanup: () => res.off?.("close", onClose),
  };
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
