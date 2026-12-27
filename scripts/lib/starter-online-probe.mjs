/**
 * starter 联网核对的纯规则与有界抓取（被 scripts/check-starter-online.mjs 与单测复用）。
 * 安全边界：仅 https 公网域名（拒绝 IP 字面量/localhost/凭据）；手工跟随 ≤maxRedirects 次并逐跳校验；
 *   独立超时与响应体上限；只读 GET，不发送凭据/私有数据；输出标签仅 origin+pathname（剥离 query/hash）。
 * 失败模式：非法 URL/新标签→invalid_url；重定向到非法目标→blocked_redirect；超时→timeout；
 *   网络错误→network；响应超限→too_large；HTTP 非 2xx→http_<status>。
 * 质量属性：FR-76、SEC-02、REL-05、MNT-01。
 */
export const ONLINE_DEFAULTS = { timeoutMs: 10_000, maxBytes: 1024 * 1024, maxRedirects: 3 };
const UA = "anic-wiki-starter-check/1.0";
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const MAX_EXPECT = 6;
const MAX_SNIPPET_LEN = 120;
const IP_LITERAL = /^(\d{1,3}\.){3}\d{1,3}$|^\[?[0-9a-f:]+\]?$/i;

/** 解析并校验公网 https URL；非法返回 null。 */
export function parsePublicHttpsUrl(raw) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 2048) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
    return null;
  }
  if (IP_LITERAL.test(host)) return null;
  return url;
}

/** 输出标签：仅 origin+pathname，剥离 query/hash，避免泄露任何参数。 */
export function safeUrlLabel(raw) {
  const url = parsePublicHttpsUrl(typeof raw === "string" ? raw : String(raw));
  return url ? `${url.origin}${url.pathname}` : "invalid-url";
}

/** 从 HTML/脚本页解析 canonical 目标（link[rel=canonical] / meta refresh / location.replace）。 */
export function resolveCanonicalTarget(body, baseUrl) {
  if (typeof body !== "string" || body.length === 0) return null;
  const patterns = [
    /<link[^>]+rel=["']canonical["'][^>]*href=["']([^"']+)["']/i,
    /<link[^>]+href=["']([^"']+)["'][^>]*rel=["']canonical["']/i,
    /<meta[^>]+http-equiv=["']refresh["'][^>]*content=["'][^"']*url=([^"';\s]+)/i,
    /window\.location\.replace\(\s*["']([^"']+)["']/i,
  ];
  for (const re of patterns) {
    const match = body.match(re);
    if (!match?.[1]) continue;
    try {
      return parsePublicHttpsUrl(new URL(match[1], baseUrl).toString());
    } catch {
      continue;
    }
  }
  return null;
}

/** 校验单条 onlineProbe；返回错误列表（空数组=合法）。 */
export function validateOnlineProbe(probe) {
  if (probe === undefined) return [];
  if (!probe || typeof probe !== "object" || Array.isArray(probe))
    return ["onlineProbe 必须为对象"];
  const errors = [];
  const allowed = new Set(["url", "expect", "latestPattern", "baselineRef", "versionLabel"]);
  for (const key of Object.keys(probe)) if (!allowed.has(key)) errors.push(`未知字段 ${key}`);
  if (probe.url !== undefined && !parsePublicHttpsUrl(probe.url))
    errors.push("url 必须为公网 https 地址");
  if (probe.expect !== undefined) {
    if (
      !Array.isArray(probe.expect) ||
      probe.expect.length === 0 ||
      probe.expect.length > MAX_EXPECT
    ) {
      errors.push(`expect 必须为 1–${MAX_EXPECT} 条非空片段`);
    } else {
      for (const s of probe.expect) {
        if (typeof s !== "string" || s.trim() === "" || s.length > MAX_SNIPPET_LEN) {
          errors.push("expect 片段必须为非空字符串且 ≤120 字符");
        }
      }
    }
  }
  if (probe.latestPattern !== undefined) {
    if (typeof probe.latestPattern !== "string" || probe.latestPattern.length > 200) {
      errors.push("latestPattern 非法");
    } else {
      try {
        new RegExp(probe.latestPattern, "g");
        if (!/\((?!\?(?:[:=!]))/.test(probe.latestPattern)) {
          errors.push("latestPattern 需包含捕获组");
        }
        if (!/^\d{1,6}$/.test(String(probe.baselineRef ?? ""))) {
          errors.push("latestPattern 需要 baselineRef 数字基线");
        }
      } catch {
        errors.push("latestPattern 不是合法正则");
      }
    }
  }
  if (probe.versionLabel !== undefined && typeof probe.versionLabel !== "string") {
    errors.push("versionLabel 必须为字符串");
  }
  if (!probe.expect && !probe.latestPattern) errors.push("需至少提供 expect 或 latestPattern");
  return errors;
}

async function readBounded(res, maxBytes) {
  const declared = Number(res.headers?.get?.("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) return { tooLarge: true };
  if (res.body && typeof res.body.getReader === "function") {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      total += buf.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return { tooLarge: true };
      }
      chunks.push(buf);
    }
    return { text: Buffer.concat(chunks).toString("utf8"), bytes: total };
  }
  const text = await res.text();
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes > maxBytes) return { tooLarge: true };
  return { text, bytes };
}

/** 单次有界 GET：仅 https 公网地址、手工跟随重定向并逐跳校验、独立超时与响应体上限。 */
export async function fetchBounded(startUrl, options = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? ONLINE_DEFAULTS.timeoutMs;
  const maxBytes = options.maxBytes ?? ONLINE_DEFAULTS.maxBytes;
  const maxRedirects = options.maxRedirects ?? ONLINE_DEFAULTS.maxRedirects;
  let current = parsePublicHttpsUrl(startUrl);
  if (!current) return { ok: false, error: "invalid_url" };
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const signal =
      typeof AbortSignal?.timeout === "function" ? AbortSignal.timeout(timeoutMs) : undefined;
    let res;
    try {
      res = await fetchImpl(current.toString(), {
        method: "GET",
        redirect: "manual",
        headers: { "user-agent": UA, accept: "text/html,text/plain,text/markdown;q=0.9,*/*;q=0.5" },
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      const name =
        err?.name === "TimeoutError" || err?.name === "AbortError" ? "timeout" : "network";
      return { ok: false, error: name };
    }
    if (REDIRECT_STATUS.has(res.status)) {
      const location = res.headers?.get?.("location");
      const next = location ? parsePublicHttpsUrl(new URL(location, current).toString()) : null;
      if (!next) return { ok: false, error: "blocked_redirect" };
      if (hop === maxRedirects) return { ok: false, error: "too_many_redirects" };
      current = next;
      continue;
    }
    if (!res.ok) return { ok: false, error: `http_${res.status}`, httpStatus: res.status };
    const body = await readBounded(res, maxBytes);
    if (body.tooLarge) return { ok: false, error: "too_large" };
    return {
      ok: true,
      status: res.status,
      finalUrl: current.toString(),
      text: body.text ?? "",
      bytes: body.bytes ?? 0,
    };
  }
  return { ok: false, error: "too_many_redirects" };
}
