/**
 * 统一检索显式适用性上下文的客户端规范化（v0.20.0，FR-93）。
 * 边界：仅 trim/去空，不做语义校验（版本/时点合法性由 Host 统一拒绝）；纯函数、无副作用。
 * 质量属性：FR-93、COMPAT-02、MNT-01。
 */
import type { SearchContextFilters } from "./api-types";

export function normalizeSearchContext(
  raw: SearchContextFilters | undefined,
): SearchContextFilters {
  const out: SearchContextFilters = {};
  if (!raw) return out;
  const language = raw.language?.trim();
  const version = raw.version?.trim();
  const environment = raw.environment?.trim();
  const asOf = raw.asOf?.trim();
  if (language) out.language = language;
  if (version) out.version = version;
  if (environment) out.environment = environment;
  if (asOf) out.asOf = asOf;
  return out;
}

export function searchContextKey(raw: SearchContextFilters | undefined): string {
  const context = normalizeSearchContext(raw);
  return [
    context.language ?? "",
    context.version ?? "",
    context.environment ?? "",
    context.asOf ?? "",
  ].join("|");
}

export function hasSearchContext(raw: SearchContextFilters | undefined): boolean {
  return Object.keys(normalizeSearchContext(raw)).length > 0;
}
