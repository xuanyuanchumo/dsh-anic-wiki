/**
 * 工作台数据/生命周期控制器 Hook：状态、检索/召回/提案、知识库、健康、运维与设置的组合与取消。
 * 职责：同源只读 API 调用、AbortController 取消过期请求、状态后台刷新合并、懒加载、上限热更新重跑。
 * 边界：不渲染 UI、不访问 DOM 结构；各领域状态由 useQueryOps / useKbDetail / useHealth / useOps / useConsoleSettings 协作；
 * 可注入 fetcher/prefix 用于测试；不 import node:*。
 * 失败模式：错误归一为 {code, fix}，保留上次成功数据；卸载/重建中止全部在途请求且不再 setState。
 * 质量属性：FR-28、SEC-06、REL-05、MNT-01、PERF-03。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createUiApi, resolveUiPrefix, type UiFetcher } from "./api";
import { UI_REFRESH_INTERVAL_MS } from "../contracts/constants";
import { isValidRefreshIntervalMs } from "../shared/ui-api";
import type { WorkbenchTabId } from "./views/WorkbenchChrome";
import { clampMaxResults } from "./workbench-utils";
import { useKbDetail } from "./use-kb-detail";
import { useHealth } from "./use-health";
import { useConsoleSettings } from "./use-console-settings";
import { useQueryOps } from "./use-query-ops";
import { useStatusPoll } from "./use-status-poll";
import { useOps } from "./use-ops";

export type { MutationOutcome } from "./workbench-utils";

export interface WorkbenchDataProps {
  prefix?: string;
  refreshIntervalMs?: number;
  maxSearchResults?: number;
  fetcher?: UiFetcher;
  /** 初始页签；宿主设置分区直接打开“设置”。 */
  initialTab?: WorkbenchTabId;
}

export function useWorkbench(props: WorkbenchDataProps = {}) {
  const refreshMs = isValidRefreshIntervalMs(props.refreshIntervalMs)
    ? props.refreshIntervalMs
    : UI_REFRESH_INTERVAL_MS;
  const maxResults = clampMaxResults(props.maxSearchResults);
  const api = useMemo(
    () => createUiApi(props.prefix ?? resolveUiPrefix(), props.fetcher),
    [props.prefix, props.fetcher],
  );
  const aliveRef = useRef(true);
  const [tab, setTabState] = useState<WorkbenchTabId>(props.initialTab ?? "status");
  const tabRef = useRef(tab);
  tabRef.current = tab;
  const programmaticTabRef = useRef(false);
  // 面板内直达动作（状态页→检索/知识库、检索→原文等）经领域 Hook 调用的是此包装：
  // 仅当页签真的变化时标记程序化切换，供工作台把焦点移入新面板（与页签条点击/键盘同一路径）。
  const setTab = useCallback((next: WorkbenchTabId) => {
    if (next !== tabRef.current) programmaticTabRef.current = true;
    setTabState(next);
  }, []);
  const consumeProgrammaticTab = useCallback(() => {
    const pending = programmaticTabRef.current;
    programmaticTabRef.current = false;
    return pending;
  }, []);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const statusPoll = useStatusPoll({ api, aliveRef, refreshMs });
  const { status, statusErr, statusLoading, statusUpdatedAt, loadStatus, cancelStatus } =
    statusPoll;
  const queryOps = useQueryOps({ api, aliveRef, maxResults, tab, setTab, status });

  const refreshStatusSilently = useCallback(() => {
    void loadStatus(false);
  }, [loadStatus]);
  const kbState = useKbDetail({ api, aliveRef, tab, setTab, status });
  const healthState = useHealth({ api, aliveRef, tab, status });
  const consoleState = useConsoleSettings({
    api,
    aliveRef,
    tab,
    onConfigSaved: refreshStatusSilently,
  });
  // 已注册知识库 ID 快照：供编译页清理已下线的知识库选择（稳定引用，避免每次渲染重跑清理 effect）
  const registeredKbIds = useMemo(() => status?.knowledgeBases?.map((kb) => kb.id), [status]);
  const opsState = useOps({
    api,
    aliveRef,
    tab,
    storageReady:
      status?.storage !== undefined &&
      (status.storage.configuredPacks ?? status.storage.packs.length) > 0,
    maintenanceReady: status?.storage !== undefined,
    kbIds: registeredKbIds,
    onStorageChanged: refreshStatusSilently,
  });

  const { cancelKb } = kbState;
  const { cancelHealth } = healthState;
  const { cancelSettings } = consoleState;
  const { cancelQueries } = queryOps;

  // 提案列表刷新后若当前打开的详情提案已不在（未截断的）列表中，说明它已被审批/清理：
  // 关闭陈旧详情面板，避免继续展示已不存在提案的正文与状态。
  useEffect(() => {
    const list = queryOps.proposals;
    const selected = opsState.proposalDetailId;
    if (!list || !selected || list.truncated) return;
    if (list.items.some((item) => item.proposalId === selected)) return;
    opsState.closeProposalDetail();
  }, [queryOps.proposals, opsState.proposalDetailId, opsState.closeProposalDetail]);

  // 挂载/卸载生命周期：卸载时中止全部在途请求并将控制器归零，避免在卸载后更新状态
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      cancelStatus();
      cancelQueries();
      cancelKb();
      cancelHealth();
      cancelSettings();
    };
  }, [cancelHealth, cancelKb, cancelQueries, cancelSettings, cancelStatus]);

  const refreshAll = async (): Promise<void> => {
    setManualRefreshing(true);
    const tasks: Array<Promise<unknown>> = [loadStatus(true)];
    if (tab === "recall" || queryOps.recall !== null) tasks.push(queryOps.loadRecall());
    if (tab === "proposals" || queryOps.proposals !== null) tasks.push(queryOps.loadProposals());
    if (tab === "health" || healthState.health !== null) tasks.push(healthState.loadHealth());
    if (tab === "kb" || kbState.kbDetail !== null) {
      tasks.push(
        kbState.loadKbDetail(
          kbState.selectedKbId,
          kbState.kbLimit,
          kbState.kbPage,
          kbState.kbDocPage,
          kbState.kbPageType,
          kbState.kbDocType,
          kbState.kbKeyword,
        ),
      );
      if (kbState.selectedPageId) tasks.push(kbState.reloadPage());
      if (kbState.selectedDocId) tasks.push(kbState.reloadDocument());
    }
    if (tab === "status" && opsState.packs !== null) tasks.push(opsState.loadPacks());
    if (tab === "status" && opsState.maintenance !== null) tasks.push(opsState.loadMaintenance());
    if (tab === "compile" && opsState.compileOverview !== null) {
      tasks.push(opsState.loadCompileOverview(opsState.compileKb || undefined));
    }
    if (tab === "settings" || consoleState.settingsData !== null) {
      tasks.push(consoleState.loadSettings());
      if (tab === "settings" || consoleState.feedbackHistory !== null) {
        tasks.push(consoleState.loadFeedbackHistory());
      }
    }
    if (
      queryOps.lastQuery &&
      (queryOps.searchResult !== null || queryOps.searchErr !== null || queryOps.searchLoading)
    ) {
      tasks.push(
        queryOps.runSearch(undefined, {
          query: queryOps.lastQuery,
          limit: queryOps.searchLimit,
          page: queryOps.searchPage,
        }),
      );
    }
    try {
      await Promise.all(tasks);
    } finally {
      if (aliveRef.current) setManualRefreshing(false);
    }
  };

  return {
    ...healthState,
    ...kbState,
    ...opsState,
    apiPrefix: api.prefix,
    tab,
    setTab: setTabState,
    consumeProgrammaticTab,
    status,
    statusErr,
    statusLoading,
    statusUpdatedAt,
    manualRefreshing,
    query: queryOps.query,
    setQuery: queryOps.setQuery,
    searchLimit: queryOps.searchLimit,
    lastQuery: queryOps.lastQuery,
    searchResult: queryOps.searchResult,
    searchErr: queryOps.searchErr,
    searchLoading: queryOps.searchLoading,
    maxResults: queryOps.maxResults,
    kbFilter: queryOps.kbFilter,
    changeKbFilter: queryOps.changeKbFilter,
    sourceTypeFilter: queryOps.sourceTypeFilter,
    changeSourceTypeFilter: queryOps.changeSourceTypeFilter,
    pageTypeFilter: queryOps.pageTypeFilter,
    changePageTypeFilter: queryOps.changePageTypeFilter,
    searchContext: queryOps.searchContext,
    changeSearchContext: queryOps.changeSearchContext,
    clearSearchContext: queryOps.clearSearchContext,
    searchPage: queryOps.searchPage,
    changeSearchPage: queryOps.changeSearchPage,
    searchInKb: queryOps.searchInKb,
    searchFor: queryOps.searchFor,
    runSearch: queryOps.runSearch,
    changeSearchLimit: queryOps.changeSearchLimit,
    settingsData: consoleState.settingsData,
    settingsErr: consoleState.settingsErr,
    settingsLoading: consoleState.settingsLoading,
    retrySettings: consoleState.retrySettings,
    saveConfig: consoleState.saveConfig,
    switchModel: consoleState.switchModel,
    submitFeedback: consoleState.submitFeedback,
    feedbackHistory: consoleState.feedbackHistory,
    feedbackHistoryErr: consoleState.feedbackHistoryErr,
    feedbackHistoryLoading: consoleState.feedbackHistoryLoading,
    retryFeedbackHistory: consoleState.retryFeedbackHistory,
    retryStatus: () => void loadStatus(true),
    retrySearch: queryOps.retrySearch,
    recall: queryOps.recall,
    recallErr: queryOps.recallErr,
    recallLoading: queryOps.recallLoading,
    recallLimit: queryOps.recallLimit,
    recallPage: queryOps.recallPage,
    changeRecallLimit: queryOps.changeRecallLimit,
    changeRecallPage: queryOps.changeRecallPage,
    routeFilter: queryOps.routeFilter,
    setRouteFilter: queryOps.setRouteFilter,
    recallKbFilter: queryOps.recallKbFilter,
    setRecallKbFilter: queryOps.setRecallKbFilter,
    retryRecall: queryOps.retryRecall,
    proposals: queryOps.proposals,
    proposalErr: queryOps.proposalErr,
    proposalLoading: queryOps.proposalLoading,
    proposalLimit: queryOps.proposalLimit,
    proposalPage: queryOps.proposalPage,
    changeProposalLimit: queryOps.changeProposalLimit,
    changeProposalPage: queryOps.changeProposalPage,
    statusFilter: queryOps.statusFilter,
    setStatusFilter: queryOps.setStatusFilter,
    kindFilter: queryOps.kindFilter,
    setKindFilter: queryOps.setKindFilter,
    proposalKbFilter: queryOps.proposalKbFilter,
    setProposalKbFilter: queryOps.setProposalKbFilter,
    retryProposals: queryOps.retryProposals,
    refreshAll,
  };
}
