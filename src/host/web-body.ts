/**
 * Web 路由请求辅助：安全读取单值请求头与有上限的 JSON 请求体。
 * 边界：不缓存原文；超限立即 413；仅接受 application/json。
 */
import type { IncomingMessage } from "node:http";

export type BodyResult = { ok: true; value: unknown } | { ok: false; status: number; code: string };

export function header(req: IncomingMessage, name: string): string {
  const v = req.headers[name];
  if (Array.isArray(v)) return v[0] ?? "";
  return typeof v === "string" ? v : "";
}

/** 读取有上限的 JSON 请求体：超出上限立即 413，解析失败 400，不缓存原文。 */
export async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<BodyResult> {
  const contentType = header(req, "content-type").trim().toLowerCase();
  if (!contentType.startsWith("application/json")) {
    return { ok: false, status: 415, code: "unsupported_media_type" };
  }
  const contentLength = header(req, "content-length").trim();
  if (contentLength) {
    const n = Number(contentLength);
    if (!Number.isFinite(n) || n < 0) return { ok: false, status: 400, code: "bad_request" };
    if (n > maxBytes) {
      req.resume();
      return { ok: false, status: 413, code: "payload_too_large" };
    }
  }
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const raw of req) {
      const chunk = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw));
      size += chunk.length;
      if (size > maxBytes) {
        req.resume();
        return { ok: false, status: 413, code: "payload_too_large" };
      }
      chunks.push(chunk);
    }
  } catch {
    return { ok: false, status: 400, code: "bad_request" };
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text.trim()) return { ok: false, status: 400, code: "empty_body" };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, status: 400, code: "invalid_json" };
  }
}
