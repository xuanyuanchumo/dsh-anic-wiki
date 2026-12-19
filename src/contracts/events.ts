/**
 * 本地观测事件、会话插件记录类型与 source 常量。
 * 职责：事件/记录命名与载荷类型（只含 ID、哈希、枚举、计数）。
 * 边界：零 Node 依赖；不得放入正文/路径/凭据。
 * 失败模式：N/A。
 * 质量属性：OBS-01、SEC-03、COMPAT-05。
 */
export const EVENT_TYPES = {
  recall: "recall",
  inject: "inject",
  ingest: "ingest",
  capture: "capture",
  approval: "approval",
  degrade: "degrade",
  error: "error",
  feedback: "feedback",
} as const;

export type EventType = (typeof EVENT_TYPES)[keyof typeof EVENT_TYPES];

export const PLUGIN_RECORD_TYPES = {
  recallDecision: "plugin:anic-wiki/recall-decision",
  captureDecision: "plugin:anic-wiki/capture-decision",
  ingestDecision: "plugin:anic-wiki/ingest-decision",
  approval: "plugin:anic-wiki/approval",
  feedback: "plugin:anic-wiki/feedback",
} as const;

export type PluginRecordType = (typeof PLUGIN_RECORD_TYPES)[keyof typeof PLUGIN_RECORD_TYPES];

export const RECALL_SOURCE_KIND = "plugin:anic-wiki/recall";

export interface ActivityEvent {
  ts: string;
  type: EventType;
  [key: string]: unknown;
}

export interface RecallSourceMeta {
  kind: typeof RECALL_SOURCE_KIND;
  form: "recall";
  traceId: string;
  tokens: number;
}

export function makeRecallSource(traceId: string, tokens: number): RecallSourceMeta {
  return { kind: RECALL_SOURCE_KIND, form: "recall", traceId, tokens };
}
