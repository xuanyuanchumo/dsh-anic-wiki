/**
 * 工作台统一分页控件：支持完整 SlicePaginationDto（含总数/总页数）与有界检索分页（无总数）。
 * 边界：仅展示元数据并触发翻页回调；旧 Host 缺省 pagination 或未提供 onChange 时不渲染。
 * 质量属性：FR-84、FR-85、COMPAT-02、MNT-01。
 */
import chrome from "./chrome.module.css";
import pager from "./pager.module.css";
import type { SearchPaginationDto, SlicePaginationDto } from "../../shared/dto";

export type PagerPagination = SlicePaginationDto | SearchPaginationDto;

export interface PagerProps {
  label: string;
  pagination: PagerPagination | undefined;
  unit?: string;
  loading?: boolean;
  onChange?: ((page: number) => void) | undefined;
}

function hasTotal(p: PagerPagination): p is SlicePaginationDto {
  return "total" in p && "totalPages" in p;
}

export function Pager(props: PagerProps) {
  const { label, pagination, unit = "条", loading = false, onChange } = props;
  if (!pagination || !onChange) return null;
  return (
    <div className={pager.bar} role="group" aria-label={label}>
      <button
        type="button"
        className={chrome.button}
        disabled={!pagination.hasPrev || loading}
        aria-label={`${label}上一页`}
        onClick={() => onChange(pagination.page - 1)}
      >
        <span>上一页</span>
      </button>
      <span className={pager.info} aria-live="polite">
        {hasTotal(pagination)
          ? `第 ${pagination.page} / ${pagination.totalPages} 页 · 共 ${pagination.total} ${unit}`
          : `第 ${pagination.page} 页 · 每页 ${pagination.pageSize} 条`}
      </span>
      <button
        type="button"
        className={chrome.button}
        disabled={!pagination.hasNext || loading}
        aria-label={`${label}下一页`}
        onClick={() => onChange(pagination.page + 1)}
      >
        <span>下一页</span>
      </button>
    </div>
  );
}
