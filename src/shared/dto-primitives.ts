/**
 * 共享 DTO 基础守卫与白名单字符常量（L0 纯函数）：供运维/设置等 DTO 守卫复用。
 * 边界：零 Node/DOM 依赖；不抛异常；仅做类型/长度/控制字符/键白名单判定。
 * 质量属性：SEC-06、COMPAT-02、MNT-01。
 */
export const KB_ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
export const DOC_ID_RE = /^[a-z0-9][a-z0-9_-]{2,127}$/;
export const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
// eslint-disable-next-line no-control-regex -- 有意拒绝控制字符
export const CONTROL_RE = /[\u0000-\u001f\u007f]/;

export function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
export function isStr(v: unknown): v is string {
  return typeof v === "string";
}
export function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
export function isBool(v: unknown): v is boolean {
  return typeof v === "boolean";
}
export function isStrArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(isStr);
}
export function onlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(obj).every((k) => allowed.includes(k));
}
export function isValidText(v: unknown, min: number, max: number): v is string {
  if (!isStr(v) || CONTROL_RE.test(v)) return false;
  const len = Array.from(v.trim()).length;
  return len >= min && len <= max;
}
export function isOptionalStringList(v: unknown, maxItems: number, maxLen: number): boolean {
  if (v === undefined) return true;
  if (!Array.isArray(v) || v.length > maxItems) return false;
  return v.every(
    (item) => isStr(item) && Array.from(item.trim()).length <= maxLen && !CONTROL_RE.test(item),
  );
}
