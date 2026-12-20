/**
 * 共享运行时守卫原语与枚举集合（Host/Client 共用，无 Node/DOM 依赖）。
 * 边界：仅类型判断与只读集合；不抛异常、不做 IO。
 * 质量属性：SEC-06、MNT-01。
 */
export function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

export function isStr(v: unknown): v is string {
  return typeof v === "string";
}

export function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

export function isStrArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(isStr);
}

export const KB_KINDS = new Set(["general", "experience", "project", "custom"]);
export const KB_CAPTURE_MODES = new Set(["off", "proposal"]);
export const PAGE_TYPES = new Set([
  "entity",
  "concept",
  "comparison",
  "project",
  "query",
  "daily",
  "other",
]);
export const RECALL_ROUTE_SETTINGS = new Set(["auto", "evidence", "wiki", "both"]);
export const FEEDBACK_KINDS = new Set(["wrong", "missing", "stale", "misjudged"]);
