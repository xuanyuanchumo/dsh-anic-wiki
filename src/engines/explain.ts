/**
 * 召回解释（awiki_explain / UI /recall 共用）。
 * 职责：按 traceId 或缺省最近一条返回候选、预算、丢弃与原因（无正文）。
 * 边界：只读 RecallEngine 内存 trace；不读观测文件。
 * 失败模式：无 trace 返回 null（工具侧转为 AW_NOT_FOUND）。
 * 质量属性：FR-12、OBS-06、FR-28。
 */
import type { RecallEngine, RecallTraceFull } from "./recall";

export interface ExplainView {
  traceId: string;
  turn: number;
  route: string;
  candidates: Array<{ id: string; plane: "evidence" | "wiki"; score: number }>;
  budget: { max: number; evidence: number; wiki: number };
  tokens: { evidence: number; wiki: number; total: number };
  droppedIds: string[];
  droppedPlanes: string | null;
  reason: string;
  degraded: boolean;
  latencyMs: number;
}

export function explainRecall(recall: RecallEngine, traceId?: string): ExplainView | null {
  const trace: RecallTraceFull | null = traceId ? recall.getTrace(traceId) : recall.getLastTrace();
  if (!trace) return null;
  return {
    traceId: trace.traceId,
    turn: trace.turn,
    route: trace.route,
    candidates: trace.candidates.map((c) => ({ ...c })),
    budget: { ...trace.budget },
    tokens: { ...trace.tokens },
    droppedIds: [...trace.droppedIds],
    droppedPlanes: trace.droppedPlanes ?? null,
    reason: trace.reason,
    degraded: trace.degraded,
    latencyMs: trace.latencyMs,
  };
}

export function lastRecallView(
  recall: RecallEngine,
): Pick<
  ExplainView,
  "traceId" | "turn" | "route" | "reason" | "latencyMs" | "tokens" | "droppedIds" | "degraded"
> | null {
  const trace = recall.getLastTrace();
  if (!trace) return null;
  return {
    traceId: trace.traceId,
    turn: trace.turn,
    route: trace.route,
    reason: trace.reason,
    latencyMs: trace.latencyMs,
    tokens: trace.tokens,
    droppedIds: trace.droppedIds,
    degraded: trace.degraded,
  };
}
