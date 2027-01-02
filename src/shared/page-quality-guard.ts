/**
 * 单页质量诊断守卫（v0.17.0，FR-90）：纯函数叶子模块，供 console-guards 与客户端复用。
 * 边界：仅结构校验；不访问存储/DOM。
 */
function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isStr(v: unknown): v is string {
  return typeof v === "string";
}
function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

const QUALITY_DIMS = ["completeness", "traceability", "freshness", "connectivity"] as const;
const QUALITY_GRADES = new Set(["A", "B", "C", "D"]);

function isQualityDimension(v: unknown): v is (typeof QUALITY_DIMS)[number] {
  return typeof v === "string" && (QUALITY_DIMS as readonly string[]).includes(v);
}

/** 单页质量诊断守卫（v0.17.0，FR-90）：可选字段，存在时严格校验形状/范围/上限。 */
export function isPageQualityDto(v: unknown): boolean {
  if (!isObj(v)) return false;
  if (!isNum(v.score) || v.score < 0 || v.score > 100) return false;
  if (typeof v.grade !== "string" || !QUALITY_GRADES.has(v.grade)) return false;
  if (!Array.isArray(v.weak) || !v.weak.every(isQualityDimension)) return false;
  if (!Array.isArray(v.dimensions) || v.dimensions.length !== QUALITY_DIMS.length) return false;
  const dimsOk = v.dimensions.every(
    (d) =>
      isObj(d) &&
      isQualityDimension(d.key) &&
      isNum(d.score) &&
      d.score >= 0 &&
      isNum(d.max) &&
      d.max > 0 &&
      d.score <= d.max,
  );
  if (!dimsOk) return false;
  if (!Array.isArray(v.hints) || v.hints.length > 8) return false;
  return v.hints.every(
    (h) =>
      isObj(h) &&
      isQualityDimension(h.dimension) &&
      isStr(h.code) &&
      h.code.length > 0 &&
      h.code.length <= 64 &&
      isStr(h.text) &&
      h.text.length > 0 &&
      h.text.length <= 300,
  );
}
