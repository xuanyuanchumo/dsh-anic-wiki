/**
 * 可选二进制文档提取适配器（经宿主 ctx.get('subprocess') 调用 pandoc/textutil/pdftotext）。
 * 职责：为 docx/pdf 生成纯文本；不拼 shell、不传用户可控参数（仅受守卫校验过的绝对路径作为 argv 元素）。
 * 边界：宿主无 subprocess 或外部工具缺失 → {ok:false, reason}，由 ImportService 映射 AW_IMPORT_UNSUPPORTED。
 * 失败模式：spawn 异常/非零退出/空输出/超时均按候选工具降级，不抛出。
 * 质量属性：FR-01、SEC-02、COMPAT-02、EXT-03。
 */
import path from "node:path";
import type {
  DocumentExtractRequest,
  DocumentExtractResult,
  DocumentExtractor,
} from "../contracts/ports";
import { sanitizeUntrusted, truncateSafe } from "../core/sanitize";
import { getService, type HostLogger } from "../host/ctx-get";
import { extractDocxBuiltin } from "./docx-builtin";

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_OUTPUT_BYTES = 20 * 1024 * 1024;
const MAX_STDERR_BYTES = 4096;
const GRACE_MS = 1000;

export interface SubprocessExtractorOptions {
  timeoutMs?: number;
}

interface Candidate {
  tool: string;
  argv: string[];
}

interface CollectedReaderLike {
  readFrom?(offset: number): { text?: unknown } | undefined;
  text?: unknown;
}

function readCollected(reader: unknown): string {
  try {
    const r = reader as CollectedReaderLike | undefined;
    if (!r) return "";
    if (typeof r.readFrom === "function") {
      const chunk = r.readFrom(0);
      return typeof chunk?.text === "string" ? chunk.text : "";
    }
    return typeof r.text === "string" ? r.text : "";
  } catch {
    return "";
  }
}

function candidatesFor(format: "docx" | "pdf", realPath: string): Candidate[] {
  if (format === "docx") {
    return [
      { tool: "pandoc", argv: ["pandoc", "-t", "plain", "--wrap=none", realPath] },
      { tool: "textutil", argv: ["textutil", "-convert", "txt", "-stdout", realPath] },
    ];
  }
  return [
    { tool: "pdftotext", argv: ["pdftotext", "-layout", realPath, "-"] },
    { tool: "pdftotext", argv: ["pdftotext", realPath, "-"] },
  ];
}

export class SubprocessDocumentExtractor implements DocumentExtractor {
  readonly kind = "subprocess" as const;
  private readonly timeoutMs: number;

  constructor(
    private readonly ctx: unknown,
    private readonly logger?: HostLogger,
    options: SubprocessExtractorOptions = {},
  ) {
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private service(): any {
    return getService(this.ctx, "subprocess");
  }

  get available(): boolean {
    return typeof this.service()?.spawn === "function";
  }

  /** docx 始终有纯 Node 内置回退；pdf 仅在宿主 subprocess 可用时声明可提取。 */
  canExtract(format: "docx" | "pdf"): boolean {
    return format === "docx" || this.available;
  }

  async extract(request: DocumentExtractRequest): Promise<DocumentExtractResult> {
    if (request.format !== "docx" && request.format !== "pdf") {
      return { ok: false, reason: "unsupported_format" };
    }
    if (request.signal?.aborted) return { ok: false, reason: "cancelled" };
    const subprocess = this.service();
    if (typeof subprocess?.spawn !== "function") {
      if (request.format === "docx") return extractDocxBuiltin(request.realPath);
      return { ok: false, reason: "subprocess_unavailable" };
    }
    let last = "no_extractor_tool";
    for (const candidate of candidatesFor(request.format, request.realPath)) {
      const controller = new AbortController();
      let timedOut = false;
      let cancelled = false;
      let handle: any;
      const onAbort = (): void => {
        cancelled = true;
        controller.abort();
        try {
          handle?.terminate?.();
        } catch {
          /* 终止失败交由 done 结算 */
        }
      };
      request.signal?.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
        try {
          handle?.terminate?.();
        } catch {
          /* 终止失败交由 done 结算 */
        }
      }, this.timeoutMs);
      timer.unref?.();
      try {
        handle = subprocess.spawn({
          argv: candidate.argv,
          cwd: path.dirname(request.realPath),
          stdio: {
            stdin: "ignore",
            stdout: { maxBytes: MAX_OUTPUT_BYTES },
            stderr: { maxBytes: MAX_STDERR_BYTES },
          },
          graceMs: GRACE_MS,
          signal: controller.signal,
        });
        const outcome = await handle?.done;
        if (cancelled || request.signal?.aborted) return { ok: false, reason: "cancelled" };
        if (timedOut) {
          last = "timeout";
          continue;
        }
        if (outcome?.exitCode !== 0) {
          const stderr = truncateSafe(
            sanitizeUntrusted(readCollected(handle?.collected?.stderr)).replace(/\s+/g, " ").trim(),
            120,
            "…",
          );
          last = `${candidate.tool}_exit_${String(outcome?.exitCode ?? "null")}${stderr ? `:${stderr}` : ""}`;
          continue;
        }
        const text = readCollected(handle?.collected?.stdout).trim();
        if (!text) {
          last = `${candidate.tool}_empty`;
          continue;
        }
        return { ok: true, text, tool: candidate.tool };
      } catch (err) {
        if (cancelled || request.signal?.aborted) return { ok: false, reason: "cancelled" };
        last = timedOut
          ? "timeout"
          : `${candidate.tool}_error:${truncateSafe(err instanceof Error ? err.message : String(err), 100, "…")}`;
      } finally {
        clearTimeout(timer);
        request.signal?.removeEventListener("abort", onAbort);
      }
    }
    if (request.format === "docx") {
      this.logger?.info?.("anic-wiki: pandoc/textutil 不可用，回退内置 DOCX 纯文本提取");
      const builtin = await extractDocxBuiltin(request.realPath);
      if (builtin.ok) return builtin;
    }
    this.logger?.warn?.(
      `anic-wiki: ${request.format} 提取不可用（${truncateSafe(last, 160, "…")}）`,
    );
    return { ok: false, reason: last };
  }
}

export function createSubprocessExtractor(
  ctx: unknown,
  logger?: HostLogger,
  options?: SubprocessExtractorOptions,
): SubprocessDocumentExtractor {
  return new SubprocessDocumentExtractor(ctx, logger, options);
}
