/**
 * 知识库只读分页工具：页码/上限夹取与通用分页切片。
 * 边界：纯函数，不访问索引/存储/配置。
 * 质量属性：FR-29、REL-05、MNT-01。
 */
import type { SlicePaginationDto } from "../shared/dto";

export const MAX_DETAIL_ITEMS = 50;
export const DEFAULT_DETAIL_ITEMS = 20;

function asPositiveInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback;
}

export function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, asPositiveInt(value, fallback)));
}

/** 通用分页夹取：页码超界夹到末页（total=0 时固定第 1 页）。 */
export function paginateSlice<T>(
  all: readonly T[],
  limitRaw: unknown,
  pageRaw: unknown,
  defaults: { limit: number; maxLimit: number },
): { items: T[]; pagination: SlicePaginationDto } {
  const pageSize = clampInt(limitRaw, defaults.limit, 1, defaults.maxLimit);
  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(asPositiveInt(pageRaw, 1), totalPages);
  const start = (page - 1) * pageSize;
  return {
    items: all.slice(start, start + pageSize),
    pagination: {
      page,
      pageSize,
      total,
      totalPages,
      hasPrev: page > 1,
      hasNext: page < totalPages,
    },
  };
}
