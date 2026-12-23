/**
 * 工作台外框：标题/刷新按钮、降级横幅与键盘可访问的页签栏。
 * 边界：纯展示 + 键盘焦点管理；不发起请求、不持有数据。
 * 质量属性：FR-28、FR-30、MNT-01、RD-04。
 */
import { useRef, type KeyboardEvent } from "react";
import styles from "../workbench.module.css";
import chrome from "./chrome.module.css";
import { Icon, type IconName } from "./Icon";
import type { TabFocusMode } from "../workbench-utils";
export type WorkbenchTabId =
  | "status"
  | "health"
  | "kb"
  | "search"
  | "recall"
  | "proposals"
  | "compile"
  | "settings";
/** conversation：会话页签（预留 composer 空间）；main：左侧栏入口打开的全局面板；settings：宿主设置分区。 */
export type WorkbenchSurface = "conversation" | "main" | "settings";

export const WORKBENCH_TABS: ReadonlyArray<{ id: WorkbenchTabId; label: string; icon: IconName }> =
  [
    { id: "status", label: "状态", icon: "status" },
    { id: "health", label: "健康", icon: "health" },
    { id: "kb", label: "知识库", icon: "kb" },
    { id: "search", label: "检索", icon: "search" },
    { id: "recall", label: "召回", icon: "recall" },
    { id: "proposals", label: "提案", icon: "proposals" },
    { id: "compile", label: "编译", icon: "compile" },
    { id: "settings", label: "设置", icon: "settings" },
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
  const isSettings = surface === "settings";
  const TitleTag = isMain || isSettings ? "h1" : "h2";
  const badge = isMain ? "全局面板" : isSettings ? "宿主设置" : "会话页签";
  return (
    <header
      className={isMain || isSettings ? `${chrome.header} ${chrome.headerMain}` : chrome.header}
    >
      <div className={chrome.titleRow}>
        <span className={chrome.titleMark} aria-hidden="true">
          <Icon name="kb" size={17} />
        </span>
        <div className={chrome.titleBlock}>
          <div className={chrome.titleLine}>
            <TitleTag className={chrome.title}>Anic Wiki / 知识库</TitleTag>
            <span className={chrome.surfaceBadge}>{badge}</span>
          </div>
          <div className={styles.subtle}>
            知识库工作台 · 同源接口 {prefix}
            {updatedAt ? ` · 状态更新 ${updatedAt}` : ""}
          </div>
        </div>
      </div>
      <div className={chrome.headerActions}>
        {surface !== "conversation" && onBack ? (
          <button type="button" className={chrome.buttonGhost} onClick={onBack}>
            <Icon name="back" size={14} className={chrome.buttonIcon} />
            <span>{isSettings ? "关闭设置" : "返回会话"}</span>
          </button>
        ) : null}
        <button type="button" className={chrome.button} onClick={onRefresh} disabled={refreshing}>
          <Icon
            name="refresh"
            size={14}
            className={refreshing ? `${chrome.buttonIcon} ${chrome.iconSpin}` : chrome.buttonIcon}
          />
          <span>{refreshing ? "刷新中…" : "刷新"}</span>
        </button>
      </div>
    </header>
  );
}

export function WorkbenchTabs(props: {
  tab: WorkbenchTabId;
  /** mode 供上层区分键盘导航与点击/程序化切换（决定焦点是否移入面板）。 */
  onTabChange: (tab: WorkbenchTabId, mode?: TabFocusMode) => void;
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
    // 键盘导航：焦点留在页签条内部（APG 可选模式），不使用户在页签间“跳出去”。
    onTabChange(next, "keyboard");
    refs.current[next]?.focus();
  };

  return (
    <div className={chrome.tabs} role="tablist" aria-label="工作台页签" onKeyDown={onKeyDown}>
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
          className={tab === t.id ? `${chrome.tab} ${chrome.tabActive}` : chrome.tab}
          onClick={() => onTabChange(t.id, "click")}
        >
          <Icon name={t.icon} size={14} className={chrome.tabIcon} />
          <span>{t.label}</span>
        </button>
      ))}
    </div>
  );
}
