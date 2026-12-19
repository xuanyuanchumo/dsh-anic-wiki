/**
 * awiki_explain：解释最近一次召回/注入决策或指定 traceId。
 * 职责：读取 trace LRU，返回候选、预算、token 与丢弃上限；输出可读文本。
 * 边界：只解释决策，不暴露正文；trace 过期/不存在返回 AW_NOT_FOUND。
 * 失败模式：AW_NOT_FOUND。
 * 质量属性：FR-16、OBS-04、SEC-03。
 */
import { objectSchema } from "../contracts/tools";
import { DomainError, okEnvelope } from "../contracts/errors";
import { explainRecall } from "../engines/explain";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optStr } from "./validate";

const EXPLAIN_SCHEMA = objectSchema({
  traceId: { type: "string", description: "召回 traceId（≤128 字符），缺省解释最近一次" },
});

export function createExplainTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_explain",
    "解释最近一次或指定 traceId 的召回/注入决策：路由、预算、token、候选取舍与丢弃上限。",
    EXPLAIN_SCHEMA,
    (raw) =>
      guarded(async () => {
        const args = raw === undefined ? {} : asObject(raw);
        const traceId = optStr(args, "traceId", 128);
        const trace = traceId ? rt.recall.getTrace(traceId) : rt.recall.getLastTrace();
        if (!trace)
          throw new DomainError(
            "AW_NOT_FOUND",
            "未找到对应召回记录（可能已过期）",
            "触发一次对话检索或省略 traceId 查看最近一次",
          );
        const view = explainRecall(rt.recall, trace.traceId);
        if (!view)
          throw new DomainError(
            "AW_NOT_FOUND",
            "未找到对应召回记录（可能已过期）",
            "省略 traceId 查看最近一次",
          );
        const lines = [
          `trace=${trace.traceId} 路由=${trace.route} 原因=${trace.reason} 耗时=${trace.latencyMs}ms`,
          `token：证据 ${trace.tokens.evidence} / Wiki ${trace.tokens.wiki} / 合计 ${trace.tokens.total}（预算 ${trace.budget.max}）`,
          `候选：${trace.candidates.map((c) => `${c.plane}:${c.id}:${c.score.toFixed(3)}`).join(", ") || "无"}`,
          `丢弃：${trace.droppedIds.length ? trace.droppedIds.join(", ") : "无"}`,
        ];
        return okEnvelope(lines.join("\n"), view);
      }),
  );
}
