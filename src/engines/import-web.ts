/**
 * 网页导入预处理：URL 校验（协议/长度/凭据/内网地址拒绝）→ 宿主 web.fetch → HTML→文本 → 受控元数据。
 * 边界：不直接发起网络请求；传输策略/超时/重定向由宿主 ctx.web provider 负责；本层只做防御性校验与确定性文本化。
 * 失败模式：非法 URL/受限主机 AW_PATH_DENIED；非 2xx/空正文/超限/抓取异常 AW_IMPORT_UNSUPPORTED/AW_IMPORT_TOO_LARGE。
 */
import { DomainError } from "../contracts/errors";
import { sha256Hex } from "../core/hash";
import type { DocumentSourceMeta } from "../contracts/ports";
import type { WebFetcher } from "./import-types";
import { assertImportActive } from "./import-signal";

export const MAX_WEB_URL_LENGTH = 2048;

/** 解析点分十进制 IPv4 为 32 位无符号整数；非法返回 undefined。 */
function parseIPv4(host: string): number | undefined {
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return undefined;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => n < 0 || n > 255)) return undefined;
  const [a, b, c, d] = nums as [number, number, number, number];
  return ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
}

/** 非公网 IPv4 判定（IANA 特殊用途地址段 + 保留/组播/广播，含 CGNAT/文档/基准/6to4）。 */
function isNonPublicIPv4(n: number): boolean {
  const a = n >>> 24;
  const b = (n >>> 16) & 0xff;
  const c = (n >>> 8) & 0xff;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 88 && c === 99) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true;
  return false;
}

/** 解析 IPv6 字面量为 8 个 16 位分组（支持 :: 压缩与末尾内嵌 IPv4）；非法返回 undefined。 */
function parseIPv6Groups(raw: string): number[] | undefined {
  const input = raw.toLowerCase();
  const dbl = input.indexOf("::");
  if (dbl >= 0 && dbl !== input.lastIndexOf("::")) return undefined;
  const head = dbl >= 0 ? input.slice(0, dbl) : input;
  const tail = dbl >= 0 ? input.slice(dbl + 2) : "";
  const toGroups = (part: string): number[] | undefined => {
    if (!part) return [];
    const tokens = part.split(":");
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i] ?? "";
      if (tok.includes(".")) {
        if (i !== tokens.length - 1) return undefined;
        const v4 = parseIPv4(tok);
        if (v4 === undefined) return undefined;
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(tok)) return undefined;
        out.push(Number.parseInt(tok, 16));
      }
    }
    return out;
  };
  const h = toGroups(head);
  const t = toGroups(tail);
  if (!h || !t) return undefined;
  if (dbl < 0) return h.length === 8 ? h : undefined;
  const zeros = 8 - h.length - t.length;
  if (zeros < 1) return undefined;
  return [...h, ...Array.from({ length: zeros }, () => 0), ...t];
}

function ipv4FromGroups(hi: number, lo: number): number {
  return (((hi & 0xffff) << 16) | (lo & 0xffff)) >>> 0;
}

/** IPv6 受限地址判定：未指定/回环/IPv4-compatible/IPv4-mapped/NAT64/6to4/Teredo/特殊用途/本地/组播。 */
function isBlockedIPv6(groups: readonly number[]): boolean {
  const [g0 = 0, g1 = 0, g2 = 0, g3 = 0, g4 = 0, g5 = 0, g6 = 0, g7 = 0] = groups;
  if (groups.every((g) => g === 0)) return true;
  const embedded = ipv4FromGroups(g6, g7);
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isNonPublicIPv4(embedded);
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isNonPublicIPv4(embedded);
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isNonPublicIPv4(embedded);
  }
  // 本地用途 NAT64 前缀 64:ff9b:1::/48 不保证可公网路由
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 1 && g3 === 0) return true;
  if (g0 === 0x2002) return isNonPublicIPv4(ipv4FromGroups(g1, g2));
  // Teredo/文档/基准/ORCHID(v1/v2)：2001::/32、2001:db8::/32、2001:2::/48、2001:10::/28、2001:20::/28
  if (g0 === 0x2001) {
    if (g1 === 0 || g1 === 0xdb8) return true;
    if (g1 === 0x0002 && g2 === 0) return true;
    if ((g1 & 0xfff0) === 0x0010 || (g1 & 0xfff0) === 0x0020) return true;
  }
  // 丢弃专用 100::/64 与新文档前缀 3fff::/20
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;
  if (g0 === 0x3fff && (g1 & 0xf000) === 0) return true;
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true;
  if ((g0 & 0xfe00) === 0xfc00) return true;
  if ((g0 & 0xff00) === 0xff00) return true;
  return false;
}

/** 防御性拒绝明显的内网/回环/链路本地/元数据主机（宿主 HTTP provider 不限制目的地址）。 */
export function isBlockedWebHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host === "metadata.google.internal" || host === "metadata") return true;
  const bracketed = host.startsWith("[") && host.endsWith("]");
  if (bracketed || host.includes(":")) {
    const inner = bracketed ? host.slice(1, -1) : host;
    const groups = parseIPv6Groups(inner);
    if (!groups) return true;
    return isBlockedIPv6(groups);
  }
  const v4 = parseIPv4(host);
  if (v4 !== undefined) return isNonPublicIPv4(v4);
  return false;
}

export interface ValidatedWebUrl {
  requestedUrl: string;
  url: URL;
}

/** 校验并规范化 URL：仅 http/https、≤2048 字符、无 userinfo、拒绝受限主机；移除 fragment。 */
export function validateWebUrl(raw: string): ValidatedWebUrl {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_WEB_URL_LENGTH) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      `url 长度必须在 1–${MAX_WEB_URL_LENGTH} 字符之间`,
      "传入合法的 http/https 网页地址",
    );
  }
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new DomainError("AW_BAD_REQUEST", "url 不是合法地址", "传入完整的 http/https 网页地址");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new DomainError(
      "AW_BAD_REQUEST",
      "url 仅支持 http/https 协议",
      "改用 http:// 或 https:// 地址",
    );
  }
  if (url.username || url.password) {
    throw new DomainError("AW_PATH_DENIED", "url 不得包含用户名或密码", "移除 URL 中的凭据后重试");
  }
  if (!url.hostname || isBlockedWebHost(url.hostname)) {
    throw new DomainError(
      "AW_PATH_DENIED",
      "url 指向受限主机（本地/内网/元数据地址），已拒绝抓取",
      "改用公网可访问的网页地址",
    );
  }
  url.hash = "";
  if (url.href.length > MAX_WEB_URL_LENGTH) {
    throw new DomainError("AW_BAD_REQUEST", "规范化后的 url 超过长度上限", "使用更短的网页地址");
  }
  return { requestedUrl: trimmed, url };
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    const lower = body.toLowerCase();
    if (lower === "nbsp") return " ";
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    if (lower.startsWith("#x")) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    }
    if (lower.startsWith("#")) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    }
    return whole;
  });
}

/** 确定性 HTML→文本：取 <title>，去 script/style 等，块级标签转行，解常见实体，压缩空白。 */
export function htmlToText(html: string): { title?: string; text: string } {
  const rawTitle = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";
  const title =
    decodeEntities(rawTitle.replace(/<[^>]*>/g, " "))
      .replace(/\s+/g, " ")
      .trim() || undefined;
  let body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<script\b[^>]*>[\s\S]*?(?:<\/script>|$)/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?(?:<\/style>|$)/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?(?:<\/noscript>|$)/gi, " ")
    .replace(/<template\b[^>]*>[\s\S]*?(?:<\/template>|$)/gi, " ")
    .replace(/<svg\b[^>]*>[\s\S]*?(?:<\/svg>|$)/gi, " ")
    .replace(/<head\b[^>]*>[\s\S]*?(?:<\/head>|$)/gi, " ");
  body = body
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(
      /<\/(?:p|div|li|tr|h[1-6]|section|article|header|footer|blockquote|pre|table|ul|ol)>/gi,
      "\n",
    )
    .replace(/<[^>]+>/g, " ");
  body = decodeEntities(body)
    .replace(/[ \t\f\v]+/g, " ")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return title ? { title, text: body } : { text: body };
}

export interface PreparedWebDocument {
  sourceUrl: string;
  requestedUrl: string;
  sourceName: string;
  docId: string;
  text: string;
  bytes: Uint8Array;
  sha256: string;
  sourceMeta: DocumentSourceMeta;
}

function toDomainError(err: unknown): DomainError {
  if (err instanceof DomainError) return err;
  const rawCode =
    err && typeof err === "object" && "code" in err ? (err as { code?: unknown }).code : undefined;
  const code = typeof rawCode === "string" ? rawCode : "";
  const message = err instanceof Error ? err.message : String(err);
  const reason = `${code ? `${code}: ` : ""}${message}`.slice(0, 160);
  return new DomainError(
    "AW_IMPORT_UNSUPPORTED",
    `网页抓取失败：${reason || "宿主 web provider 不可用"}`,
    "确认宿主已启用 ctx.web provider 且 URL 可公开访问，或转存为 md/txt 后导入",
  );
}

/** 抓取并预处理网页为可导入文档；失败一律映射为明确 DomainError，不污染索引。 */
export async function prepareWebDocument(
  fetcher: WebFetcher,
  rawUrl: string,
  options: { maxSourceBytes: number; nowIso: string; signal?: AbortSignal },
): Promise<PreparedWebDocument> {
  const { requestedUrl, url: parsedRequest } = validateWebUrl(rawUrl);
  assertImportActive(options.signal, "网页抓取");
  let outcome;
  try {
    outcome = await fetcher.fetch(parsedRequest.href, options.signal);
  } catch (err) {
    throw toDomainError(err);
  }
  assertImportActive(options.signal, "网页抓取");
  if (!outcome.ok) {
    throw new DomainError(
      "AW_IMPORT_UNSUPPORTED",
      `网页抓取失败：${outcome.code ? `${outcome.code}: ` : ""}${outcome.reason}`.slice(0, 200),
      "确认宿主 web provider 可用且 URL 可访问，或转存为 md/txt 后导入",
    );
  }
  if (
    !Number.isInteger(outcome.statusCode) ||
    outcome.statusCode < 200 ||
    outcome.statusCode >= 300
  ) {
    throw new DomainError(
      "AW_IMPORT_UNSUPPORTED",
      `网页返回非成功状态码 ${String(outcome.statusCode).slice(0, 8)}`,
      "确认 URL 可公开访问后重试",
    );
  }
  let finalUrl: URL;
  try {
    finalUrl = validateWebUrl(outcome.url || parsedRequest.href).url;
  } catch (err) {
    if (err instanceof DomainError) {
      throw new DomainError(
        "AW_PATH_DENIED",
        `重定向后的地址被拒绝：${err.message}`,
        "改用可直接访问的公网网页地址",
      );
    }
    throw toDomainError(err);
  }
  const converted =
    outcome.kind === "html"
      ? htmlToText(outcome.content)
      : { text: outcome.content.replace(/\r\n/g, "\n").trim() };
  const text = converted.text.trim();
  if (!text) {
    throw new DomainError(
      "AW_IMPORT_UNSUPPORTED",
      "网页正文为空（可能为纯脚本渲染或仅包含二进制/附件内容）",
      "改用可提取文本的网页，或转存为 md/txt 后导入",
    );
  }
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength > options.maxSourceBytes) {
    throw new DomainError(
      "AW_IMPORT_TOO_LARGE",
      `网页正文 ${bytes.byteLength} 字节超过 maxSourceBytes=${options.maxSourceBytes}`,
      "改用更短的页面，或调整 evidence.maxSourceBytes",
    );
  }
  const sourceUrl = finalUrl.href;
  const domain = finalUrl.hostname.slice(0, 253);
  const pageTitle = converted.title?.slice(0, 200);
  const sourceName = (pageTitle ? `${pageTitle} - ${domain}` : sourceUrl).slice(0, 200);
  const sourceMeta: DocumentSourceMeta = {
    sourceUrl,
    requestedUrl,
    siteDomain: domain,
    ...(pageTitle ? { pageTitle } : {}),
    fetchedAt: options.nowIso,
    statusCode: outcome.statusCode,
    truncated: Boolean(outcome.truncated),
    contentType: outcome.kind === "html" ? "text/html" : "text/plain",
  };
  return {
    sourceUrl,
    requestedUrl,
    sourceName,
    docId: sha256Hex(sourceUrl).slice(0, 16),
    text,
    bytes,
    sha256: sha256Hex(bytes),
    sourceMeta,
  };
}
