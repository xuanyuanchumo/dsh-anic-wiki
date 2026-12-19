/**
 * v4 会话消息 source 声明。
 * 职责：导出生产者自有 kind 与构造函数。
 * 边界：L0 纯常量/纯函数；禁止旧式 `{kind:'plugin', plugin}`。
 * 质量属性：COMPAT-05。
 */
import { RECALL_SOURCE_KIND } from "./events";
import type { RecallSourceMeta } from "./events";

export { RECALL_SOURCE_KIND };

export function makeRecallSource(traceId: string, tokens: number): RecallSourceMeta {
  return { kind: RECALL_SOURCE_KIND, form: "recall", traceId, tokens };
}
