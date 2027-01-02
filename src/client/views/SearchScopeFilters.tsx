/**
 * 检索范围筛选控件（v0.19.0 从 SearchPanel 拆出）：知识库/来源类型/页面类型三个只读下拉。
 * 边界：仅呈现与回调，不持有状态、不发请求；任一回调缺省时对应下拉不渲染（旧 Host/旧调用兼容）。
 * 质量属性：FR-28、FR-92、UX-02、COMP-02。
 */
import styles from "../workbench.module.css";
import { DOCUMENT_SOURCE_TYPES, documentSourceTypeLabel } from "../../shared/document-source";
import { PAGE_TYPE_LABELS, PAGE_TYPES } from "../../shared/page-types";

export interface SearchScopeFiltersProps {
  kbFilter?: string;
  kbOptions?: ReadonlyArray<{ id: string; label: string }>;
  onKbFilterChange?: (kb: string) => void;
  sourceTypeFilter?: string;
  onSourceTypeFilterChange?: (sourceType: string) => void;
  pageTypeFilter?: string;
  onPageTypeFilterChange?: (pageType: string) => void;
}

export function SearchScopeFilters(props: SearchScopeFiltersProps) {
  const {
    kbFilter = "all",
    kbOptions = [],
    onKbFilterChange,
    sourceTypeFilter = "all",
    onSourceTypeFilterChange,
    pageTypeFilter = "all",
    onPageTypeFilterChange,
  } = props;
  return (
    <>
      {kbOptions.length > 0 && onKbFilterChange ? (
        <select
          className={styles.select}
          aria-label="知识库范围"
          value={kbFilter}
          onChange={(e) => onKbFilterChange(e.target.value)}
        >
          <option value="all">全部知识库</option>
          {kbOptions.map((kb) => (
            <option key={kb.id} value={kb.id}>
              {kb.label}
            </option>
          ))}
        </select>
      ) : null}
      {onSourceTypeFilterChange ? (
        <select
          className={styles.select}
          aria-label="来源类型"
          value={sourceTypeFilter}
          onChange={(e) => onSourceTypeFilterChange(e.target.value)}
        >
          <option value="all">全部来源</option>
          {DOCUMENT_SOURCE_TYPES.map((type) => (
            <option key={type} value={type}>
              {documentSourceTypeLabel(type)}
            </option>
          ))}
        </select>
      ) : null}
      {onPageTypeFilterChange ? (
        <select
          className={styles.select}
          aria-label="页面类型"
          value={pageTypeFilter}
          onChange={(e) => onPageTypeFilterChange(e.target.value)}
        >
          <option value="all">全部页面类型</option>
          {PAGE_TYPES.map((type) => (
            <option key={type} value={type}>
              {PAGE_TYPE_LABELS[type]}
            </option>
          ))}
        </select>
      ) : null}
    </>
  );
}
