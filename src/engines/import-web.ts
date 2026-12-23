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
import { isBlockedWebHost, parseIPv4 } from "./net-guard";

export const MAX_WEB_URL_LENGTH = 2048;

// 地址判定逻辑已迁至 engines/net-guard（纯函数、可独立测试）；此处再导出保持既有导入不变。
export { isBlockedWebHost } from "./net-guard";

export interface ValidatedWebUrl {
  requestedUrl: string;
  url: URL;
}

/**
 * DNS 解析结果校验（SSRF-1，ANIC-69）。
 * 字面量校验只能挡住 IP 字面量；`localtest.me`、`127.0.0.1.nip.io` 这类域名解析到回环/内网，
 * 以及 DNS rebinding（先返回公网 IP 通过校验再换成内网 IP）都只能靠"对解析结果做判定"来拦。
 * 这里对所有 A/AAAA 结果套用与字面量相同的受限判定：任一结果受限即整体拒绝（fail-closed）。
 *
 * 注意：本函数在**请求前**做一次解析校验，属于防御性最小实现；真正的"钉住 IP"要求宿主
 * web provider 支持自定义 lookup（当前 DSH 未暴露该接缝），因此残余 rebinding 风险由
 * 宿主网络策略兜底，已在 SEC 文档标注为已知残余风险。
 */
export type HostResolver = (hostname: string) => Promise<string[]>;

/** 默认解析器：仅在引擎层按需动态导入 node:dns，保持纯层无 Node 依赖。 */
async function defaultResolve(hostname: string): Promise<string[]> {
  const dns = await import("node:dns/promises");
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => entry.address);
}

let resolver: HostResolver | undefined;

/** 测试注入点：替换 DNS 解析器（不影响生产默认行为）。 */
export function setWebHostResolver(fn: HostResolver | undefined): void {
  resolver = fn;
}

/** 判定单个已解析 IP 是否受限（复用字面量判定，IPv4/IPv6 均覆盖）。 */
export function isBlockedResolvedAddress(address: string): boolean {
  return isBlockedWebHost(address);
}

/**
 * 解析并校验主机：受限即抛 AW_PATH_DENIED。
 * 解析失败（ENOTFOUND/EAI_AGAIN 等）按"无法证明安全"处理 → 拒绝（fail-closed）。
 *
 * @param explicit 显式 resolver（优先于模块级注入点与系统 DNS）。测试应传此项而非依赖全局单例。
 */
export async function assertHostResolvesPublic(
  hostname: string,
  explicit?: HostResolver,
): Promise<void> {
  const host = hostname
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "");
  if (!host) {
    throw new DomainError("AW_PATH_DENIED", "url 主机为空", "改用公网可访问的网页地址");
  }
  // IP 字面量无需 DNS：validateWebUrl 已判过，这里再判一次保持单一入口。
  if (parseIPv4(host) !== undefined || host.includes(":")) {
    if (isBlockedWebHost(host)) {
      throw new DomainError(
        "AW_PATH_DENIED",
        "url 指向受限主机（本地/内网/元数据地址），已拒绝抓取",
        "改用公网可访问的网页地址",
      );
    }
    return;
  }
  let addresses: string[];
  try {
    addresses = await (explicit ?? resolver ?? defaultResolve)(host);
  } catch {
    throw new DomainError(
      "AW_PATH_DENIED",
      "域名解析失败，无法确认目标为公网地址，已拒绝抓取",
      "确认域名可解析后重试，或转存为 md/txt 后导入",
    );
  }
  if (addresses.length === 0) {
    throw new DomainError(
      "AW_PATH_DENIED",
      "域名未解析到任何地址，已拒绝抓取",
      "确认域名 A/AAAA 记录后重试",
    );
  }
  for (const address of addresses) {
    if (isBlockedResolvedAddress(address)) {
      throw new DomainError(
        "AW_PATH_DENIED",
        "域名解析到受限地址（本地/内网/元数据），已拒绝抓取",
        "改用解析到公网地址的域名",
      );
    }
  }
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
  options: {
    maxSourceBytes: number;
    nowIso: string;
    signal?: AbortSignal;
    /**
     * 可选显式 resolver（优先于模块级注入点）。
     * 生产不传即用系统 DNS；测试传显式函数，避免依赖 `setWebHostResolver` 的全局单例，
     * 从而消除并发/跨用例互相覆盖导致的随机失败。
     */
    resolveHost?: HostResolver;
  },
): Promise<PreparedWebDocument> {
  const { requestedUrl, url: parsedRequest } = validateWebUrl(rawUrl);
  // 字面量校验之外还要校验 DNS 解析结果：localtest.me / *.nip.io 这类域名可解析到 127.0.0.1，
  // 仅做字面量校验等于没有防护（SSRF-1，ANIC-69）。
  await assertHostResolvesPublic(parsedRequest.hostname, options.resolveHost);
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
    // 重定向后的主机也必须过 DNS 解析校验，否则"公网 302 → 内网域名"可绕过首跳校验。
    await assertHostResolvesPublic(finalUrl.hostname, options.resolveHost);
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
  // 跨主机/协议降级跳转即使最终地址合规，也说明中间跳可能已访问过内网；
  // 宿主一次性跟随的 provider 无法逐跳校验，故对跳转本身采取 fail-closed。
  if (
    finalUrl.hostname !== parsedRequest.hostname ||
    finalUrl.protocol !== parsedRequest.protocol
  ) {
    throw new DomainError(
      "AW_PATH_DENIED",
      "网页发生了跨主机或跨协议跳转，无法逐跳校验目标地址，已拒绝导入",
      "把跳转后的最终地址直接作为 url 重试",
    );
  }
  // 转换前先按字节上限拦截原始正文：htmlToText 会做多次全文正则替换，超大输入会放大内存峰值。
  if (new TextEncoder().encode(outcome.content).byteLength > options.maxSourceBytes) {
    throw new DomainError(
      "AW_IMPORT_TOO_LARGE",
      `网页原始正文超过 maxSourceBytes=${options.maxSourceBytes}`,
      "改用更短的页面，或调整 evidence.maxSourceBytes",
    );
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
