/**
 * 共享运行时守卫原语与枚举集合（Host/Client 共用，无 Node/DOM 依赖）。
 * 边界：仅类型判断与只读集合；不抛异常、不做 IO。
 * 关键纪律：本文件的每个枚举集合都必须从唯一真相源派生或本身就是真相源，
 *   禁止在别处复制同一清单（历史上 PAGE_TYPES 曾有 4 份副本、FEEDBACK_KINDS 2 份，已合并）。
 * 质量属性：SEC-06、MNT-01。
 */
import { PAGE_TYPE_SET } from "./page-types";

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
/** 页面类型集合：派生于 shared/page-types 的唯一清单，禁止本地复制。 */
export const PAGE_TYPES = PAGE_TYPE_SET;
export const RECALL_ROUTE_SETTINGS = new Set(["auto", "evidence", "wiki", "both"]);
/**
 * 反馈类型清单（唯一真相源）：engines/governance 与 settings 校验都从这里取。
 * 顺序即 UI 与错误文案顺序。
 */
export const FEEDBACK_KIND_LIST = ["wrong", "missing", "stale", "misjudged"] as const;
export type FeedbackKind = (typeof FEEDBACK_KIND_LIST)[number];
/** 显式放宽为 ReadonlySet<string>：守卫输入是任意字符串，收窄会迫使调用方先断言。 */
export const FEEDBACK_KINDS: ReadonlySet<string> = new Set(FEEDBACK_KIND_LIST);
