/**
 * 知识库详情流转/分类投影守卫（v0.14.0，Host/Client 共用）。
 * 边界：仅校验 JSON 形状与有限计数；不访问 Node/DOM。
 */
import { isNum, isObj } from "./guards-core";

function isNonNegInt(v: unknown): v is number {
  return isNum(v) && Number.isInteger(v) && v >= 0;
}

export function isKbClassificationShape(value: unknown): boolean {
  if (!isObj(value) || !isObj(value.pagesByType) || !isObj(value.documentsBySourceType)) {
    return false;
  }
  return (
    Object.values(value.pagesByType).every(isNonNegInt) &&
    Object.values(value.documentsBySourceType).every(isNonNegInt)
  );
}

export function isKbFlowShape(value: unknown): boolean {
  return (
    isObj(value) &&
    isNonNegInt(value.documents) &&
    isNonNegInt(value.chunks) &&
    isNonNegInt(value.pages) &&
    isNonNegInt(value.pendingProposals) &&
    isNonNegInt(value.totalProposals)
  );
}
