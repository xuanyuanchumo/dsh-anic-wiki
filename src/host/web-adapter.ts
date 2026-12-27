/**
 * 宿主可选 ctx.web.fetch 适配器：把 DSH WebRuntime.fetch 包装为插件内部 WebFetcher。
 * 证据边界：DSH KB `site/reference/subsystems/web.md`（fetch(request:{url}, signal?) → {url,statusCode,body:{kind,content},truncated}；失败抛 WebError）。
 * 边界：能力缺失返回 undefined（fail-soft）；所有异常转结构化 {ok:false}，不向工具层抛裸错误。
 */
import { getService, type HostLogger } from "./ctx-get";
import type { WebFetchOutcome, WebFetcher } from "../engines/import-types";

const FETCH_TIMEOUT_MS = 20_000;

/**
 * 正文硬上限（字符）。宿主 web.fetch 不限制响应体大小，也不做解压炸弹防护；
 * 若不在适配器层拦截，超大 HTML 会先被整串驻留内存、再经 htmlToText 的 8 次全文正则替换，
 * 峰值可达输入的数倍 → 插件/宿主 OOM（NET-1，ANIC-69）。
 * 取值 = MAX_SOURCE_BYTES（8 MiB）的 2 倍字符数，为 HTML 标签与实体留出余量。
 */
const MAX_RESPONSE_CHARS = 16 * 1024 * 1024;

interface RawWebService {
  fetch?: (
    request: { url: string },
    signal?: AbortSignal,
  ) => Promise<{
    url?: unknown;
    statusCode?: unknown;
    body?: { kind?: unknown; content?: unknown };
    truncated?: unknown;
  }>;
}

export function createWebFetcher(ctx: unknown, logger?: HostLogger): WebFetcher | undefined {
  const web = getService(ctx, "web") as RawWebService | undefined;
  if (typeof web?.fetch !== "function") return undefined;
  const fetchFn = web.fetch.bind(web);
  return {
    async fetch(url: string, callerSignal?: AbortSignal): Promise<WebFetchOutcome> {
      let cleanup = (): void => undefined;
      try {
        const timeoutSignal =
          typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
            ? AbortSignal.timeout(FETCH_TIMEOUT_MS)
            : undefined;
        let signal = timeoutSignal;
        if (callerSignal) {
          if (callerSignal.aborted) {
            return { ok: false, code: "ABORTED", reason: "web.fetch 已取消" };
          }
          const anyFn = (AbortSignal as unknown as { any?: (list: AbortSignal[]) => AbortSignal })
            .any;
          if (typeof anyFn === "function") {
            signal = anyFn.call(AbortSignal, [
              callerSignal,
              ...(timeoutSignal ? [timeoutSignal] : []),
            ]);
          } else {
            // 旧运行时无 AbortSignal.any：手工桥接调用方取消与超时，避免回退分支把超时信号丢弃。
            const controller = new AbortController();
            const onCallerAbort = (): void => controller.abort(callerSignal.reason);
            callerSignal.addEventListener("abort", onCallerAbort, { once: true });
            const timer = setTimeout(
              () => controller.abort(new Error("web.fetch timeout")),
              FETCH_TIMEOUT_MS,
            );
            timer.unref?.();
            cleanup = () => {
              clearTimeout(timer);
              callerSignal.removeEventListener("abort", onCallerAbort);
            };
            signal = controller.signal;
          }
        }
        const res = await fetchFn({ url }, signal);
        const kind = res?.body?.kind;
        const content = res?.body?.content;
        if ((kind !== "html" && kind !== "text") || typeof content !== "string") {
          return {
            ok: false,
            code: "WEB_UNSUPPORTED_CONTENT_TYPE",
            reason: "web.fetch 返回不支持的正文类型",
          };
        }
        const statusCode = typeof res?.statusCode === "number" ? res.statusCode : 0;
        // 先拦体积再返回：后续 htmlToText 会做多次全文正则替换，超大输入会放大内存峰值。
        if (content.length > MAX_RESPONSE_CHARS) {
          return {
            ok: false,
            code: "WEB_TOO_LARGE",
            reason: `web.fetch 正文 ${content.length} 字符超过上限 ${MAX_RESPONSE_CHARS}`,
          };
        }
        return {
          ok: true,
          url: typeof res?.url === "string" && res.url ? res.url : url,
          statusCode,
          kind,
          content,
          truncated: res?.truncated === true,
        };
      } catch (err) {
        const rawCode =
          err && typeof err === "object" && "code" in err
            ? (err as { code?: unknown }).code
            : undefined;
        const code = typeof rawCode === "string" ? rawCode : "";
        const message = err instanceof Error ? err.message : String(err);
        logger?.warn?.(`anic-wiki: web.fetch 失败 ${code || "unknown"}: ${message.slice(0, 120)}`);
        return {
          ok: false,
          ...(code ? { code } : {}),
          reason: (message || "web provider unavailable").slice(0, 160),
        };
      } finally {
        cleanup();
      }
    },
  };
}
