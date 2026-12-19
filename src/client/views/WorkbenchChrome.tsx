/**
 * 工作台外框：标题/刷新按钮、降级横幅与键盘可访问的页签栏。
 * 边界：纯展示 + 键盘焦点管理；不发起请求、不持有数据。
 * 质量属性：FR-28、MNT-01、RD-04。
 */
import { useRef, type KeyboardEvent } from "react";
import styles from "../workbench.module.css";
export type WorkbenchTabId = "status" | "search" | "recall" | "proposals";
/** conversation：会话页签（预留 composer 空间）；main：左侧栏入口打开的全局面板。 */
export type WorkbenchSurface = "conversation" | "main";

export const WORKBENCH_TABS: ReadonlyArray<{ id: WorkbenchTabId; label: string }> = [
  { id: "status", label: "状态" },
  { id: "search", label: "检索" },
  { id: "recall", label: "召回" },
  { id: "proposals", label: "提案" },
];

export function WorkbenchHeader(props: {
  prefix: string;
  updatedAt: string | null;
  refreshing: boolean;
  onRefresh: () => void;
  surface?: WorkbenchSurface | undefined;
  onBack?: (() => void) | undefined;
}) {
  const { prefix, updatedAt, refreshing, onRefresh, surface = "conversation", onBack } = props;
  const isMain = surface === "main";
  const TitleTag = isMain ? "h1" : "h2";
  return (
    <header className={isMain ? `${styles.header} ${styles.headerMain}` : styles.header}>
      <div className={styles.titleRow}>
        {isMain ? (
          <span className={styles.titleMark} aria-hidden="true">
            AW
          </span>
        ) : null}
        <div>
          <TitleTag className={styles.title}>Anic Wiki / 知识库</TitleTag>
          <div className={styles.subtle}>
            只读工作台 · 同源接口 {prefix}
            {updatedAt ? ` · 状态更新 ${updatedAt}` : ""}
          </div>
        </div>
      </div>
      <div className={styles.headerActions}>
        {isMain && onBack ? (
          <button type="button" className={styles.buttonGhost} onClick={onBack}>
            ← 返回会话
          </button>
        ) : null}
        <button type="button" className={styles.button} onClick={onRefresh} disabled={refreshing}>
          {refreshing ? "刷新中…" : "刷新"}
        </button>
      </div>
    </header>
  );
}

export function WorkbenchTabs(props: {
  tab: WorkbenchTabId;
  onTabChange: (tab: WorkbenchTabId) => void;
  idPrefix?: string;
}) {
  const { tab, onTabChange, idPrefix = "awiki" } = props;
  const refs = useRef<Partial<Record<WorkbenchTabId, HTMLButtonElement | null>>>({});

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const idx = WORKBENCH_TABS.findIndex((t) => t.id === tab);
    let nextIdx = idx;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % WORKBENCH_TABS.length;
    else if (e.key === "ArrowLeft")
      nextIdx = (idx - 1 + WORKBENCH_TABS.length) % WORKBENCH_TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = WORKBENCH_TABS.length - 1;
    else return;
    e.preventDefault();
    const next = WORKBENCH_TABS[nextIdx]!.id;
    onTabChange(next);
    refs.current[next]?.focus();
  };

  return (
    <div className={styles.tabs} role="tablist" aria-label="工作台页签" onKeyDown={onKeyDown}>
      {WORKBENCH_TABS.map((t) => (
        <button
          key={t.id}
          ref={(el) => {
            refs.current[t.id] = el;
          }}
          id={`${idPrefix}-tab-${t.id}`}
          type="button"
          role="tab"
          aria-selected={tab === t.id}
          aria-controls={`${idPrefix}-panel-${t.id}`}
          tabIndex={tab === t.id ? 0 : -1}
          className={tab === t.id ? `${styles.tab} ${styles.tabActive}` : styles.tab}
          onClick={() => onTabChange(t.id)}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}
