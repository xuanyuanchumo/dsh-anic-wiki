/**
 * 工作台数据/生命周期控制器 Hook：状态、检索、召回、提案的加载、取消与轮询。
 * 职责：同源只读 API 调用、AbortController 取消过期请求、状态后台刷新合并、懒加载、上限热更新重跑。
 * 边界：不渲染 UI、不访问 DOM 结构；可注入 fetcher/prefix 用于测试；不 import node:*。
 * 失败模式：错误归一为 {code, fix}，保留上次成功数据；卸载/重建中止全部在途请求且不再 setState。
 * 质量属性：FR-28、SEC-06、REL-05、MNT-01、PERF-03。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createUiApi, resolveUiPrefix, type UiFetcher } from "./api";
import type { ProposalDto, RecallTraceDto, SearchResultDto, StatusDto } from "../shared/dto";
import { MAX_QUERY_CHARS, UI_REFRESH_INTERVAL_MS } from "../contracts/constants";
import { isValidRefreshIntervalMs } from "../shared/ui-api";
import type { ErrorInfo } from "./views/ErrorBox";
import type { WorkbenchTabId } from "./views/WorkbenchChrome";
import { clampMaxResults, clockNow, isAbort, toErrorInfo } from "./workbench-utils";

export interface WorkbenchDataProps {
  prefix?: string;
  refreshIntervalMs?: number;
  maxSearchResults?: number;
  fetcher?: UiFetcher;
}

function cancelController(ref: { current: AbortController | null }): void {
  const ac = ref.current;
  ref.current = null;
  ac?.abort();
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
  const [tab, setTab] = useState<WorkbenchTabId>("status");

  const [status, setStatus] = useState<StatusDto | null>(null);
  const [statusErr, setStatusErr] = useState<ErrorInfo | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusUpdatedAt, setStatusUpdatedAt] = useState<string | null>(null);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const statusAbort = useRef<AbortController | null>(null);
  const statusInFlight = useRef(false);

  const [query, setQuery] = useState("");
  const [searchLimit, setSearchLimit] = useState(() => Math.min(5, maxResults));
  const [kbFilter, setKbFilter] = useState("all");
  const [lastQuery, setLastQuery] = useState("");
  const [searchResult, setSearchResult] = useState<SearchResultDto | null>(null);
  const [searchErr, setSearchErr] = useState<ErrorInfo | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchAbort = useRef<AbortController | null>(null);
  /** 上次成功结果对应的检索范围，用于切换范围后阻止展示带新标签的陈旧结果。 */
  const searchResultScopeRef = useRef("all");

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

  const loadStatus = useCallback(
    async (showLoading = true) => {
      if (!showLoading && statusInFlight.current) return;
      cancelController(statusAbort);
      const ac = new AbortController();
      statusAbort.current = ac;
      statusInFlight.current = true;
      if (showLoading) setStatusLoading(true);
      try {
        const dto = await api.status(ac.signal);
        if (ac.signal.aborted || !aliveRef.current) return;
        setStatus(dto);
        setStatusErr(null);
        setStatusUpdatedAt(clockNow());
      } catch (err) {
        if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
        setStatusErr(toErrorInfo(err));
      } finally {
        if (statusAbort.current === ac) {
          statusAbort.current = null;
          statusInFlight.current = false;
          if (aliveRef.current) setStatusLoading(false);
        }
      }
    },
    [api],
  );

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

  // 挂载/卸载生命周期：卸载时中止全部在途请求并将控制器归零，避免在卸载后更新状态
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      cancelController(statusAbort);
      statusInFlight.current = false;
      cancelController(searchAbort);
      cancelController(recallAbort);
      cancelController(proposalAbort);
    };
  }, []);

  // 初始状态加载（api 身份变化时重新加载）；与轮询/可见性监听分离，避免调刷新间隔打断检索
  useEffect(() => {
    void loadStatus(true);
    return () => {
      cancelController(statusAbort);
      statusInFlight.current = false;
    };
  }, [loadStatus]);

  // 周期刷新仅状态，页面隐藏时跳过；在途时合并后台请求，防止慢接口 + 短间隔形成请求风暴
  useEffect(() => {
    if (refreshMs <= 0) return undefined;
    const onVisible = (): void => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        void loadStatus(false);
      }
    };
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void loadStatus(false);
    }, refreshMs);
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", onVisible);
    }
    return () => {
      clearInterval(timer);
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", onVisible);
      }
    };
  }, [loadStatus, refreshMs]);

  // 懒加载：仅在首次切到对应页签且无数据、无在途请求、无错误时触发
  useEffect(() => {
    if (tab === "recall" && recall === null && !recallLoading && !recallErr) void loadRecall();
    if (tab === "proposals" && proposals === null && !proposalLoading && !proposalErr) {
      void loadProposals();
    }
  }, [
    tab,
    recall,
    recallLoading,
    recallErr,
    proposals,
    proposalLoading,
    proposalErr,
    loadRecall,
    loadProposals,
  ]);

  const runSearch = (
    e?: FormEvent,
    overrides?: { query?: string; limit?: number; kb?: string },
  ): Promise<void> => {
    e?.preventDefault();
    const raw = overrides?.query ?? query;
    const q = raw.trim();
    const scope = overrides?.kb ?? kbFilter;
    const kb = scope !== "all" ? scope : undefined;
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
    if (q !== lastQuery || scope !== searchResultScopeRef.current) setSearchResult(null);
    return api
      .search(q, limit, ac.signal, kb)
      .then((dto) => {
        if (!ac.signal.aborted && aliveRef.current) {
          searchResultScopeRef.current = scope;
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
    searchInKb,
    runSearch,
    changeSearchLimit,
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
