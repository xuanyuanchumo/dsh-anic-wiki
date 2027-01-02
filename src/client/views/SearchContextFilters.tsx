/**
 * 统一检索适用性上下文控件（v0.20.0，FR-93）：语言/版本/环境/时点四个可选输入。
 * 边界：只呈现与回调，不发起请求；不校验语义（Host 统一校验并返回 invalid_filter）。
 * 质量属性：FR-93、UX-02、COMPAT-02、MNT-01。
 */
import { useId } from "react";
import styles from "../workbench.module.css";
import flow from "./flow.module.css";
import type { SearchContextFilters as SearchContextValue } from "../api-types";

export interface SearchContextFiltersProps {
  value: SearchContextValue;
  onChange: (next: SearchContextValue) => void;
  onClear?: () => void;
}

const FIELDS = [
  { key: "language", label: "语言", placeholder: "如 java / typescript", maxLength: 32 },
  { key: "version", label: "版本", placeholder: "如 17 / 21.0", maxLength: 32 },
  { key: "environment", label: "环境", placeholder: "如 production", maxLength: 32 },
  { key: "asOf", label: "时点", placeholder: "如 2026-06-01", maxLength: 40 },
] as const;

export function SearchContextFilters(props: SearchContextFiltersProps) {
  const { value, onChange, onClear } = props;
  const groupId = useId();
  const active = FIELDS.filter((field) => (value[field.key] ?? "").trim() !== "").length;
  return (
    <details className={styles.details}>
      <summary>适用性上下文（可选{active > 0 ? `，已填 ${active} 项` : ""}）</summary>
      <div className={flow.filterRow}>
        {FIELDS.map((field) => (
          <label key={field.key} className={flow.contextField} htmlFor={`${groupId}-${field.key}`}>
            {field.label}
            <input
              id={`${groupId}-${field.key}`}
              type="text"
              className={flow.listFilterInput}
              aria-label={`查询上下文-${field.label}`}
              placeholder={field.placeholder}
              maxLength={field.maxLength}
              autoComplete="off"
              spellCheck={false}
              value={value[field.key] ?? ""}
              onChange={(event) => onChange({ ...value, [field.key]: event.target.value })}
            />
          </label>
        ))}
        {active > 0 && onClear ? (
          <button type="button" className={flow.chipButton} onClick={onClear}>
            清除上下文
          </button>
        ) : null}
      </div>
      <span className={flow.listFilterHint}>
        点击「搜索」后应用；翻页或切换范围沿用当前上下文。仅作用于 Wiki
        页面命中：语言/版本/环境不匹配只提示并降权，时点会排除未生效、过期或归档页面。
      </span>
    </details>
  );
}
