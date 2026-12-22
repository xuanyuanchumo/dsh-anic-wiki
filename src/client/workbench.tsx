/**
 * Anic Wiki 工作台：状态 / 健康 / 知识库 / 检索 / 召回 / 提案 / 设置 七个页签。
 * 职责：渲染加载态、空态、错误态（code+fix）、降级态；键盘可切换页签；数据与生命周期由 useWorkbench 管理。
 * 边界：内容视图读取同源 GET；设置仅经受控写路由修改白名单配置/默认模型/知识反馈；仍无内容写入、审批或删除按钮。
 * 质量属性：FR-28、FR-29、FR-31、SEC-06、REL-05、MNT-01、RD-04。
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
import { KnowledgeBasePanel } from "./views/KnowledgeBasePanel";
import { HealthPanel } from "./views/HealthPanel";
import { SettingsPanel } from "./views/SettingsPanel";
import { WorkbenchHeader, WorkbenchTabs } from "./views/WorkbenchChrome";
import { defaultKnowledgeBaseSummaries } from "../shared/knowledge-bases";
import { useWorkbench, type WorkbenchDataProps } from "./use-workbench";

export type { WorkbenchSurface };
export type { ErrorInfo };

export interface WorkbenchProps extends WorkbenchDataProps {
  /** conversation：会话页签（预留 composer 空间）；main：左侧栏入口打开的全局面板；settings：宿主设置分区。 */
  surface?: WorkbenchSurface;
  /** 全局面板“返回会话”/宿主设置分区“关闭设置”动作。 */
  onBack?: (() => void) | undefined;
}

const RECALL_LIMIT_OPTIONS = [5, 10];
const PROPOSAL_LIMIT_OPTIONS = [20, 50];
const KB_LIMIT_OPTIONS = [5, 20, 50];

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
        className={
          surface === "main" || surface === "settings"
            ? `${styles.root} ${styles.rootMain}`
            : styles.root
        }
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
            onOpenKb={wb.openKbPage}
          />
        ) : null}
        {wb.tab === "health" ? (
          <HealthPanel
            idPrefix={idPrefix}
            health={wb.health}
            err={wb.healthErr}
            loading={wb.healthLoading}
            kbFilter={wb.healthKbFilter}
            kbOptions={kbOptions}
            onKbFilterChange={wb.selectHealthKb}
            onRetry={wb.retryHealth}
            onOpenPage={wb.openPageInKb}
            onOpenKb={wb.openKbPage}
          />
        ) : null}
        {wb.tab === "kb" ? (
          <KnowledgeBasePanel
            idPrefix={idPrefix}
            status={wb.status}
            selectedKbId={wb.selectedKbId}
            detail={wb.kbDetail}
            limit={wb.kbLimit}
            limitOptions={KB_LIMIT_OPTIONS}
            loading={wb.kbLoading}
            err={wb.kbErr}
            onSelectKb={wb.selectKb}
            onLimitChange={wb.changeKbLimit}
            onRetry={wb.retryKb}
            onSearchKb={wb.searchInKb}
            onOpenSettings={() => wb.setTab("settings")}
            selectedPageId={wb.selectedPageId}
            pageDetail={wb.pageDetail}
            pageLoading={wb.pageLoading}
            pageErr={wb.pageErr}
            onOpenPage={wb.openPage}
            onClosePage={wb.closePage}
            onRetryPage={wb.retryPage}
            page={wb.kbPage}
            docPage={wb.kbDocPage}
            onPageChange={wb.changeKbPage}
            onDocPageChange={wb.changeKbDocPage}
            selectedDocId={wb.selectedDocId}
            docDetail={wb.docDetail}
            docLoading={wb.docLoading}
            docErr={wb.docErr}
            onOpenDocument={wb.openDocument}
            onCloseDocument={wb.closeDocument}
            onRetryDocument={wb.retryDocument}
            onDocChunkPageChange={wb.changeDocumentPage}
            studyResult={wb.studyResult}
            studyErr={wb.studyErr}
            studyLoading={wb.studyLoading}
            onStudy={wb.studyKnowledge}
            focusChunkId={wb.focusChunkId}
            onOpenCitation={wb.openCitationInKb}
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
            sourceTypeFilter={wb.sourceTypeFilter}
            onSourceTypeFilterChange={wb.changeSourceTypeFilter}
            onOpenSource={wb.openDocumentInKb}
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
        {wb.tab === "settings" ? (
          <SettingsPanel
            idPrefix={idPrefix}
            settings={wb.settingsData}
            err={wb.settingsErr}
            loading={wb.settingsLoading}
            onRetry={wb.retrySettings}
            onSaveConfig={wb.saveConfig}
            onSwitchModel={wb.switchModel}
            onSubmitFeedback={wb.submitFeedback}
            feedbackHistory={wb.feedbackHistory}
            feedbackHistoryErr={wb.feedbackHistoryErr}
            feedbackHistoryLoading={wb.feedbackHistoryLoading}
            onRefreshFeedbackHistory={wb.retryFeedbackHistory}
          />
        ) : null}

        <footer className={styles.subtle}>
          知识库读写分离：页面/文档/提案内容仅查看，写入与审批仍经工具和宿主审批通道；设置仅通过宿主配置、默认模型与知识治理反馈服务受控修改。
        </footer>
      </section>
    </div>
  );
}
