/**
 * 工具定义汇总与宿主注册（13 个 awiki_* 工具 + 可选旧名别名）。
 * 职责：构造 ToolDefinition[]；通过 ctx.get('tools').register 注册并在卸载时释放。
 * 边界：注册失败只记录日志并返回已成功数量；不直接调用工具 execute。
 * 失败模式：宿主无 tools 服务时返回 0；不抛异常。
 * 质量属性：FR-09..17、EXT-03、COMPAT-04。
 */
import type { ToolDefinition } from "./types";
import type { ToolRuntime } from "./types";
import { createSearchTool } from "./search";
import { createReadTool } from "./read";
import { createStatusTool } from "./status";
import { createImportTool } from "./import";
import { createMemorySearchTool } from "./memory-search";
import { createMemorySaveTool } from "./memory-save";
import { createExplainTool } from "./explain";
import { createCompileTool } from "./compile";
import { createLintTool } from "./lint";
import { createFeedbackTool } from "./feedback";
import { createStorageTool } from "./storage";
import { createProposalTool } from "./proposal";
import { createLifecycleTool } from "./lifecycle";
import { DomainError, asDomainError, failEnvelope } from "../contracts/errors";
import { getService, type HostLogger } from "../host/ctx-get";
import { RuntimeLifecycle, signalOf } from "../host/runtime-lifecycle";

const LEGACY_ALIASES: Record<string, string> = {
  kb_search: "awiki_search",
  kb_read: "awiki_read",
  kb_status: "awiki_status",
  kb_import: "awiki_import",
  wiki_search: "awiki_memory_search",
  wiki_save: "awiki_memory_save",
  kb_compile: "awiki_compile",
  kb_lint: "awiki_lint",
};

export function buildTools(rt: ToolRuntime): ToolDefinition[] {
  return [
    createSearchTool(rt),
    createReadTool(rt),
    createStatusTool(rt),
    createImportTool(rt),
    createMemorySearchTool(rt),
    createMemorySaveTool(rt),
    createExplainTool(rt),
    createCompileTool(rt),
    createLintTool(rt),
    createFeedbackTool(rt),
    createStorageTool(rt),
    createProposalTool(rt),
    createLifecycleTool(rt),
  ];
}

export interface ToolRegistrationReport {
  name: string;
  ok: boolean;
  error?: string;
}

/** 工具执行生命周期包装：draining 期间拒绝新调用并在入口/工具内转发合并后的取消信号。 */
async function executeTracked(
  lifecycle: RuntimeLifecycle | undefined,
  tool: ToolDefinition,
  args: unknown,
  exec?: unknown,
  host?: unknown,
): Promise<Awaited<ReturnType<ToolDefinition["execute"]>>> {
  if (!lifecycle) return tool.execute(args, exec, host);
  try {
    return await lifecycle.run(tool.name, async () => {
      const runtimeExec = lifecycle.withSignal(exec);
      if (signalOf(runtimeExec)?.aborted) {
        const hostAborted = signalOf(exec)?.aborted === true;
        throw new DomainError(
          "AW_DEGRADED",
          hostAborted
            ? `${tool.name} 已取消：宿主中止信号已触发`
            : `${tool.name} 已取消：插件正在卸载或热重载`,
          hostAborted
            ? "重试工具调用；如持续超时请检查宿主工具超时配置"
            : "等待宿主完成插件热重载后重试",
        );
      }
      return tool.execute(args, runtimeExec, host);
    });
  } catch (err) {
    const domain = asDomainError(err);
    const hostAborted = signalOf(exec)?.aborted === true;
    return failEnvelope(
      domain.code,
      domain.message,
      domain.fix,
      undefined,
      hostAborted ? false : lifecycle.draining,
    );
  }
}

export function registerTools(
  ctx: unknown,
  tools: ToolDefinition[],
  legacy = false,
  logger?: HostLogger,
  onReport?: (report: ToolRegistrationReport) => void,
  lifecycle?: RuntimeLifecycle,
): () => void {
  const svc = getService(ctx, "tools");
  if (!svc || typeof svc.register !== "function") {
    logger?.info?.("anic-wiki: 宿主无 tools 服务，跳过工具注册");
    return () => undefined;
  }
  const disposers: Array<() => void> = [];
  const all: ToolDefinition[] = [...tools];
  if (legacy) {
    for (const [alias, target] of Object.entries(LEGACY_ALIASES)) {
      const base = tools.find((t) => t.name === target);
      if (base) all.push({ ...base, name: alias });
    }
  }
  for (const tool of all) {
    const wrapped = {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      output: tool.output,
      execute: (args: unknown, exec?: unknown, host?: unknown) =>
        executeTracked(lifecycle, tool, args, exec, host),
    };
    try {
      const d = svc.register(wrapped);
      if (typeof d === "function") disposers.push(d as () => void);
      onReport?.({ name: tool.name, ok: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      logger?.warn?.(`anic-wiki: 工具 ${tool.name} 注册失败：${message}`);
      onReport?.({ name: tool.name, ok: false, error: message });
    }
  }
  return () => {
    for (const d of disposers.splice(0)) {
      try {
        d();
      } catch {
        /* 卸载释放失败不阻塞 */
      }
    }
  };
}
