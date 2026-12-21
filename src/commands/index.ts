/**
 * 斜杠命令：/awiki-status、/awiki-recall-diagnose、/awiki-reindex（不产生模型轮次）。
 * 职责：复用 Runtime 状态/解释视图；确定性文本输出。
 * 边界：只读，reindex 仅重建 index.md（不修改页面内容）。
 * 失败模式：未知子命令/trace 缺失返回 {kind:'error'}；注册异常不抛。
 * 质量属性：FR-23、PERF-04、COMPAT-02。
 */
import { getService, type HostLogger } from "../host/ctx-get";
import { extractJobContext } from "../host/jobs-adapter";
import type { ToolRuntime } from "../tools/types";
import { explainRecall } from "../engines/explain";

export function formatExplain(traceId: string, rt: ToolRuntime): { ok: boolean; text: string } {
  const view = traceId ? explainRecall(rt.recall, traceId) : explainRecall(rt.recall, undefined);
  if (!view)
    return {
      ok: false,
      text: traceId ? `未找到召回 trace：${traceId}（可能已过期）` : "尚无召回记录。",
    };
  const lines = [
    `anic-wiki recall trace=${view.traceId}`,
    `turn=${view.turn} route=${view.route} reason=${view.reason} latency=${view.latencyMs}ms degraded=${view.degraded}`,
    `tokens evidence=${view.tokens.evidence} wiki=${view.tokens.wiki} total=${view.tokens.total} budget=${view.budget.max}`,
    `candidates=${view.candidates.map((c) => `${c.plane}:${c.id}:${c.score.toFixed(4)}`).join(",") || "none"}`,
    `dropped=${view.droppedIds.join(",") || "none"}`,
  ];
  return { ok: true, text: lines.join("\n") };
}

export function registerCommands(ctx: unknown, rt: ToolRuntime, logger?: HostLogger): () => void {
  const commands = getService(ctx, "commands");
  if (!commands || typeof commands.register !== "function") {
    logger?.info?.("anic-wiki: 宿主无 commands 服务，跳过斜杠命令注册");
    return () => undefined;
  }
  const disposers: Array<() => void> = [];
  const defs = [
    {
      name: "awiki-status",
      description: "查看 anic-wiki 状态（宿主能力/证据计数/Wiki 与提案/最近召回/降级）",
      input: { hint: "" },
      handler: async () => {
        try {
          const dto = await rt.status();
          const text = [
            `anic-wiki ${dto.version}`,
            `host: ${dto.host.caps.available}/${dto.host.caps.total}${dto.host.caps.missing.length ? ` missing=${dto.host.caps.missing.join(",")}` : ""}`,
            `evidence: backend=${dto.evidence.backend} docs=${dto.evidence.documents} chunks=${dto.evidence.chunks}`,
            `wiki: vault=${dto.compilation.vault} pages=${dto.compilation.pages} proposalsPending=${dto.compilation.proposalsPending}`,
            ...(dto.storage
              ? [
                  `storage: mode=${dto.storage.mode} snapshot=${dto.storage.snapshotPolicy} packs=${dto.storage.packs.length}${dto.storage.git ? ` git=${dto.storage.git.initialized ? (dto.storage.git.readOnly ? "readonly" : "ready") : "uninitialized"} remote=${dto.storage.git.remoteEnabled ? dto.storage.git.syncMode : "off"}` : ""}`,
                ]
              : []),
            `degraded: ${dto.degraded.length ? dto.degraded.join(",") : "none"}`,
          ].join("\n");
          return { kind: "success", text };
        } catch (err) {
          return {
            kind: "error",
            text: `状态读取失败：${err instanceof Error ? err.message : String(err)}`,
          };
        }
      },
    },
    {
      name: "awiki-recall-diagnose",
      description: "诊断最近一次或指定 traceId 的召回/注入决策",
      input: { hint: "[traceId]" },
      handler: async (payload: { rawInput?: string } | undefined) => {
        const traceId =
          String(payload?.rawInput ?? "")
            .trim()
            .split(/\s+/)[0] ?? "";
        const res = formatExplain(traceId, rt);
        return { kind: res.ok ? "success" : "error", text: res.text };
      },
    },
    {
      name: "awiki-reindex",
      description: "重建 Wiki index.md（不改动页面正文）",
      input: { hint: "" },
      handler: async (payload?: unknown) => {
        try {
          const wiki = rt.wiki as unknown as { rebuildIndex?: () => Promise<void> };
          if (typeof wiki.rebuildIndex !== "function") {
            return { kind: "error", text: "当前 Wiki 存储不支持重建索引。" };
          }
          if (rt.jobs?.available) {
            const started = rt.jobs.startTask({
              kind: "anic-wiki-reindex",
              label: "anic-wiki reindex wiki index.md",
              ...extractJobContext(payload),
              task: async (job) => {
                job.progress("rebuilding index.md");
                await wiki.rebuildIndex?.();
                const pages = await rt.wiki.listPages();
                job.append(`rebuilt index.md (${pages.length} pages)\n`);
                return { pages: pages.length };
              },
            });
            if (started.ok) {
              return {
                kind: "success",
                text: `已提交后台索引重建任务（jobId=${started.jobId}）。使用 job_output 查看结果。`,
              };
            }
          }
          await wiki.rebuildIndex();
          const pages = await rt.wiki.listPages();
          return {
            kind: "success",
            text: `已重建 index.md（${pages.length} 个页面；jobs 不可用，已同步执行；degraded:jobs）。`,
          };
        } catch (err) {
          return {
            kind: "error",
            text: `重建索引失败：${err instanceof Error ? err.message : String(err)}`,
          };
        }
      },
    },
  ];
  for (const def of defs) {
    try {
      const d = commands.register(def);
      if (typeof d === "function") disposers.push(d as () => void);
    } catch (err) {
      logger?.warn?.(
        `anic-wiki: 命令 ${def.name} 注册失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return () => {
    for (const d of disposers.splice(0)) {
      try {
        d();
      } catch {
        /* ignore */
      }
    }
  };
}
