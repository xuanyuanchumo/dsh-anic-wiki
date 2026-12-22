/**
 * 工作台数据/生命周期控制器 Hook：状态、检索、召回、提案的加载、取消与轮询。
 * 职责：同源只读 API 调用、AbortController 取消过期请求、状态后台刷新合并、懒加载、上限热更新重跑。
 * 边界：不渲染 UI、不访问 DOM 结构；知识库详情与设置页状态由 useKbDetail / useConsoleSettings 协作；
 * 可注入 fetcher/prefix 用于测试；不 import node:*。
 * 失败模式：错误归一为 {code, fix}，保留上次成功数据；卸载/重建中止全部在途请求且不再 setState。
 * 质量属性：FR-28、SEC-06、REL-05、MNT-01、PERF-03。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createUiApi, resolveUiPrefix, type UiFetcher } from "./api";
import type { ProposalDto, RecallTraceDto, SearchResultDto } from "../shared/dto";
import { MAX_QUERY_CHARS, UI_REFRESH_INTERVAL_MS } from "../contracts/constants";
import { isValidRefreshIntervalMs } from "../shared/ui-api";
import { isDocumentSourceType } from "../shared/document-source";
import type { ErrorInfo } from "./views/ErrorBox";
import type { WorkbenchTabId } from "./views/WorkbenchChrome";
import { cancelController, clampMaxResults, isAbort, toErrorInfo } from "./workbench-utils";
import { useKbDetail } from "./use-kb-detail";
import { useHealth } from "./use-health";
import { useConsoleSettings } from "./use-console-settings";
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
  const [tab, setTab] = useState<WorkbenchTabId>(props.initialTab ?? "status");
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const statusPoll = useStatusPoll({ api, aliveRef, refreshMs });
  const { status, statusErr, statusLoading, statusUpdatedAt, loadStatus, cancelStatus } =
    statusPoll;

  const [query, setQuery] = useState("");
  const [searchLimit, setSearchLimit] = useState(() => Math.min(5, maxResults));
  const [kbFilter, setKbFilter] = useState("all");
  const [sourceTypeFilter, setSourceTypeFilter] = useState("all");
  const [lastQuery, setLastQuery] = useState("");
  const [searchResult, setSearchResult] = useState<SearchResultDto | null>(null);
  const [searchErr, setSearchErr] = useState<ErrorInfo | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchAbort = useRef<AbortController | null>(null);
  /** 上次成功结果对应的检索范围（kb|sourceType），用于切换范围后阻止展示带新标签的陈旧结果。 */
  const searchResultScopeRef = useRef("all|all");

  const [recall, setRecall] = useState<RecallTraceDto | null>(null);
  const [recallErr, setRecallErr] = useState<ErrorInfo | null>(null);
  const [recallLoading, setRecallLoading] = useState(false);
  const [recallLimit, setRecallLimit] = useState(5);
  const [routeFilter, setRouteFilter] = useState("all");
  const [recallKbFilter, setRecallKbFilter] = useState("all");
  const recallAbort = useRef<AbortController | null>(null);

  const [proposals, setProposals] = useState<ProposalDto | null>(null);
  const [proposalErr, setProposalErr] = useState<ErrorInfo | null>(null);
  const [proposalLoading, setProposalLoading] = useState(false);
  const [proposalLimit, setProposalLimit] = useState(20);
  const [statusFilter, setStatusFilter] = useState("all");
  const [kindFilter, setKindFilter] = useState("all");
  const [proposalKbFilter, setProposalKbFilter] = useState("all");
  const proposalAbort = useRef<AbortController | null>(null);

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
  const opsState = useOps({
    api,
    aliveRef,
    tab,
    storageReady:
      status?.storage !== undefined &&
      (status.storage.configuredPacks ?? status.storage.packs.length) > 0,
    maintenanceReady: status?.storage !== undefined,
    onStorageChanged: refreshStatusSilently,
  });

  const loadRecall = useCallback(
    async (limit: number = recallLimit) => {
      cancelController(recallAbort);
      const ac = new AbortController();
      recallAbort.current = ac;
      setRecallLoading(true);
      try {
        const dto = await api.recall(limit, ac.signal);
        if (ac.signal.aborted || !aliveRef.current) return;
        setRecall(dto);
        setRecallErr(null);
      } catch (err) {
        if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
        setRecallErr(toErrorInfo(err));
      } finally {
        if (recallAbort.current === ac) {
          recallAbort.current = null;
          if (aliveRef.current) setRecallLoading(false);
        }
      }
    },
    [api, recallLimit],
  );

  const loadProposals = useCallback(
    async (limit: number = proposalLimit) => {
      cancelController(proposalAbort);
      const ac = new AbortController();
      proposalAbort.current = ac;
      setProposalLoading(true);
      try {
        const dto = await api.proposals(limit, ac.signal);
        if (ac.signal.aborted || !aliveRef.current) return;
        setProposals(dto);
        setProposalErr(null);
      } catch (err) {
        if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
        setProposalErr(toErrorInfo(err));
      } finally {
        if (proposalAbort.current === ac) {
          proposalAbort.current = null;
          if (aliveRef.current) setProposalLoading(false);
        }
      }
    },
    [api, proposalLimit],
  );

  const { cancelKb } = kbState;
  const { cancelHealth } = healthState;
  const { cancelSettings } = consoleState;

  // 挂载/卸载生命周期：卸载时中止全部在途请求并将控制器归零，避免在卸载后更新状态
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      cancelStatus();
      cancelController(searchAbort);
      cancelController(recallAbort);
      cancelController(proposalAbort);
      cancelKb();
      cancelHealth();
      cancelSettings();
    };
  }, [cancelHealth, cancelKb, cancelSettings, cancelStatus]);

  // 懒加载：召回/提案仅在首次切到对应页签且无数据、无在途请求、无错误时触发
  useEffect(() => {
    if (tab === "recall" && recall === null && !recallLoading && !recallErr) void loadRecall();
    if (tab === "proposals" && proposals === null && !proposalLoading && !proposalErr) {
      void loadProposals();
    }
    // 依赖中仅放触发所需状态，函数引用变化由内部参数约束范围
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, recall, recallLoading, recallErr, proposals, proposalLoading, proposalErr]);

  const runSearch = (
    e?: FormEvent,
    overrides?: { query?: string; limit?: number; kb?: string; sourceType?: string },
  ): Promise<void> => {
    e?.preventDefault();
    const raw = overrides?.query ?? query;
    const q = raw.trim();
    const scope = overrides?.kb ?? kbFilter;
    const kb = scope !== "all" ? scope : undefined;
    const sourceScope = overrides?.sourceType ?? sourceTypeFilter;
    const sourceType = isDocumentSourceType(sourceScope) ? sourceScope : undefined;
    const reject = (text: string, fix: string): Promise<void> => {
      cancelController(searchAbort);
      setSearchLoading(false);
      setSearchErr({ code: "AW_BAD_REQUEST", text, fix });
      setSearchResult(null);
      searchResultScopeRef.current = "";
      setLastQuery("");
      return Promise.resolve();
    };
    if (!q) return reject("请输入检索词", "输入 1–500 字符的关键词后点击搜索");
    if (Array.from(q).length > MAX_QUERY_CHARS) {
      return reject(`检索词超过 ${MAX_QUERY_CHARS} 字符`, "缩短关键词后重试");
    }
    const limit = Math.max(1, Math.min(overrides?.limit ?? searchLimit, maxResults));
    cancelController(searchAbort);
    const ac = new AbortController();
    searchAbort.current = ac;
    setSearchLoading(true);
    setSearchErr(null);
    if (q !== lastQuery) setLastQuery(q);
    const scopeKey = `${scope}|${sourceScope}`;
    if (q !== lastQuery || scopeKey !== searchResultScopeRef.current) setSearchResult(null);
    return api
      .search(q, limit, ac.signal, kb, sourceType)
      .then((dto) => {
        if (!ac.signal.aborted && aliveRef.current) {
          searchResultScopeRef.current = scopeKey;
          setSearchResult(dto);
        }
      })
      .catch((err: unknown) => {
        if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
        setSearchErr(toErrorInfo(err));
      })
      .finally(() => {
        if (searchAbort.current === ac) {
          searchAbort.current = null;
          if (aliveRef.current) setSearchLoading(false);
        }
      });
  };

  // 检索上限随配置热更新收缩时，同步上限并按当前上限重跑已有/在途检索
  useEffect(() => {
    const clamped = Math.max(1, Math.min(searchLimit, maxResults));
    if (clamped === searchLimit) return;
    setSearchLimit(clamped);
    if (lastQuery && (searchResult !== null || searchErr !== null || searchLoading)) {
      void runSearch(undefined, { query: lastQuery, limit: clamped });
    }
  }, [maxResults]);

  const changeSearchLimit = (next: number): void => {
    const clamped = Math.max(1, Math.min(next, maxResults));
    setSearchLimit(clamped);
    if (lastQuery && (searchResult !== null || searchLoading)) {
      void runSearch(undefined, { query: lastQuery, limit: clamped });
    }
  };

  const changeKbFilter = (next: string): void => {
    setKbFilter(next);
    if (lastQuery && (searchResult !== null || searchErr !== null || searchLoading)) {
      void runSearch(undefined, { query: lastQuery, limit: searchLimit, kb: next });
    }
  };

  const changeSourceTypeFilter = (next: string): void => {
    setSourceTypeFilter(next);
    if (lastQuery && (searchResult !== null || searchErr !== null || searchLoading)) {
      void runSearch(undefined, { query: lastQuery, limit: searchLimit, sourceType: next });
    }
  };

  /** 从状态页知识库卡片直达检索页并带入该知识库范围。 */
  const searchInKb = (kbId: string): void => {
    setTab("search");
    changeKbFilter(kbId);
  };

  // 状态刷新发现当前所选自定义知识库已被移除时，自动回退到“全部”并重跑检索
  useEffect(() => {
    if (kbFilter === "all" || !status?.knowledgeBases) return;
    if (status.knowledgeBases.some((kb) => kb.id === kbFilter)) return;
    setKbFilter("all");
    if (lastQuery && (searchResult !== null || searchLoading)) {
      void runSearch(undefined, { query: lastQuery, limit: searchLimit, kb: "all" });
    }
  }, [status, kbFilter]);

  const changeRecallLimit = (next: number): void => {
    setRecallLimit(next);
    void loadRecall(next);
  };

  const changeProposalLimit = (next: number): void => {
    setProposalLimit(next);
    void loadProposals(next);
  };

  const refreshAll = async (): Promise<void> => {
    setManualRefreshing(true);
    const tasks: Array<Promise<unknown>> = [loadStatus(true)];
    if (tab === "recall" || recall !== null) tasks.push(loadRecall());
    if (tab === "proposals" || proposals !== null) tasks.push(loadProposals());
    if (tab === "health" || healthState.health !== null) tasks.push(healthState.loadHealth());
    if (tab === "kb" || kbState.kbDetail !== null) {
      tasks.push(
        kbState.loadKbDetail(
          kbState.selectedKbId,
          kbState.kbLimit,
          kbState.kbPage,
          kbState.kbDocPage,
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
    if (lastQuery && (searchResult !== null || searchErr !== null || searchLoading)) {
      tasks.push(runSearch(undefined, { query: lastQuery, limit: searchLimit }));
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
    setTab,
    status,
    statusErr,
    statusLoading,
    statusUpdatedAt,
    manualRefreshing,
    query,
    setQuery,
    searchLimit,
    lastQuery,
    searchResult,
    searchErr,
    searchLoading,
    maxResults,
    kbFilter,
    changeKbFilter,
    sourceTypeFilter,
    changeSourceTypeFilter,
    searchInKb,
    runSearch,
    changeSearchLimit,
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
    retrySearch: () => void runSearch(undefined, { query: lastQuery || query, limit: searchLimit }),
    recall,
    recallErr,
    recallLoading,
    recallLimit,
    changeRecallLimit,
    routeFilter,
    setRouteFilter,
    recallKbFilter,
    setRecallKbFilter,
    retryRecall: () => void loadRecall(),
    proposals,
    proposalErr,
    proposalLoading,
    proposalLimit,
    changeProposalLimit,
    statusFilter,
    setStatusFilter,
    kindFilter,
    setKindFilter,
    proposalKbFilter,
    setProposalKbFilter,
    retryProposals: () => void loadProposals(),
    refreshAll,
  };
}
