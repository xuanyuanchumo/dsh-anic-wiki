/**
 * Anic Wiki 只读工作台：状态 / 证据检索 / 最近召回 / 提案清单四个页签。
 * 职责：渲染加载态、空态、错误态（code+fix）、降级态；键盘可切换页签；数据与生命周期由 useWorkbench 管理。
 * 边界：只调用 UiApi 的同源只读 GET；无写入/审批/删除按钮（仅本地复制引用）；不 import node:*。
 * 质量属性：FR-28、SEC-06、REL-05、MNT-01、RD-04。
 */
import { useId } from "react";
import styles from "./workbench.module.css";
import type { WorkbenchSurface } from "./views/WorkbenchChrome";
import {
  ProposalsPanel,
  RecallPanel,
  SearchPanel,
  StatusPanel,
  type ErrorInfo,
} from "./views/panels";
import { WorkbenchHeader, WorkbenchTabs } from "./views/WorkbenchChrome";
import { defaultKnowledgeBaseSummaries } from "../shared/knowledge-bases";
import { useWorkbench, type WorkbenchDataProps } from "./use-workbench";

export type { WorkbenchSurface };
export type { ErrorInfo };

export interface WorkbenchProps extends WorkbenchDataProps {
  /** conversation：会话页签（预留 composer 空间）；main：左侧栏入口打开的全局面板。 */
  surface?: WorkbenchSurface;
  /** 全局面板的“返回会话”动作；仅 main 表面显示。 */
  onBack?: (() => void) | undefined;
}

const RECALL_LIMIT_OPTIONS = [5, 10];
const PROPOSAL_LIMIT_OPTIONS = [20, 50];

export function Workbench(props: WorkbenchProps = {}) {
  const surface = props.surface ?? "conversation";
  const rawId = useId();
  const idPrefix = `awiki-${rawId.replace(/[^a-zA-Z0-9_-]/g, "") || "x"}`;
  const wb = useWorkbench(props);
  const kbOptions = (wb.status?.knowledgeBases ?? defaultKnowledgeBaseSummaries()).map((kb) => ({
    id: kb.id,
    label: kb.label,
  }));

  return (
    <div
      data-anic-wiki="1"
      data-anic-wiki-surface={surface}
      data-conversation-composer-overlay={surface === "conversation" ? "" : undefined}
    >
      <section
        className={surface === "main" ? `${styles.root} ${styles.rootMain}` : styles.root}
        aria-label="Anic Wiki 工作台"
        aria-busy={wb.manualRefreshing}
      >
        <WorkbenchHeader
          prefix={wb.apiPrefix}
          updatedAt={wb.statusUpdatedAt}
          refreshing={wb.manualRefreshing}
          onRefresh={() => void wb.refreshAll()}
          surface={surface}
          onBack={props.onBack}
        />

        {wb.status && wb.status.degraded.length > 0 ? (
          <div className={styles.banner} role="status">
            降级状态：{wb.status.degraded.join("、")}
          </div>
        ) : null}

        <WorkbenchTabs tab={wb.tab} onTabChange={wb.setTab} idPrefix={idPrefix} />

        {wb.tab === "status" ? (
          <StatusPanel
            idPrefix={idPrefix}
            status={wb.status}
            err={wb.statusErr}
            loading={wb.statusLoading}
            updatedAt={wb.statusUpdatedAt}
            onRetry={wb.retryStatus}
            onSearchKb={wb.searchInKb}
          />
        ) : null}
        {wb.tab === "search" ? (
          <SearchPanel
            idPrefix={idPrefix}
            query={wb.query}
            onQueryChange={wb.setQuery}
            limit={wb.searchLimit}
            maxResults={wb.maxResults}
            onLimitChange={wb.changeSearchLimit}
            onSubmit={wb.runSearch}
            loading={wb.searchLoading}
            result={wb.searchResult}
            explainQuery={wb.lastQuery}
            err={wb.searchErr}
            onRetry={wb.retrySearch}
            kbFilter={wb.kbFilter}
            kbOptions={kbOptions}
            onKbFilterChange={wb.changeKbFilter}
          />
        ) : null}
        {wb.tab === "recall" ? (
          <RecallPanel
            idPrefix={idPrefix}
            recall={wb.recall}
            err={wb.recallErr}
            loading={wb.recallLoading}
            limit={wb.recallLimit}
            limitOptions={RECALL_LIMIT_OPTIONS}
            onLimitChange={wb.changeRecallLimit}
            routeFilter={wb.routeFilter}
            onRouteFilterChange={wb.setRouteFilter}
            kbFilter={wb.recallKbFilter}
            kbOptions={kbOptions}
            onKbFilterChange={wb.setRecallKbFilter}
            onRetry={wb.retryRecall}
          />
        ) : null}
        {wb.tab === "proposals" ? (
          <ProposalsPanel
            idPrefix={idPrefix}
            proposals={wb.proposals}
            err={wb.proposalErr}
            loading={wb.proposalLoading}
            limit={wb.proposalLimit}
            limitOptions={PROPOSAL_LIMIT_OPTIONS}
            onLimitChange={wb.changeProposalLimit}
            statusFilter={wb.statusFilter}
            onStatusFilterChange={wb.setStatusFilter}
            kindFilter={wb.kindFilter}
            onKindFilterChange={wb.setKindFilter}
            kbFilter={wb.proposalKbFilter}
            kbOptions={kbOptions}
            onKbFilterChange={wb.setProposalKbFilter}
            onRetry={wb.retryProposals}
          />
        ) : null}

        <footer className={styles.subtle}>
          只读视图：不提供写入、审批或删除操作；写入请通过工具与宿主审批通道。
        </footer>
      </section>
    </div>
  );
}
