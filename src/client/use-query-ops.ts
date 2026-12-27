/**
 * 工作台查询域 Hook：检索、召回追踪与提案列表的状态、范围过滤、上限热更新与懒加载。
 * 职责：同源只读 API 调用、AbortController 取消过期请求、上限收缩/自定义知识库移除时重跑检索。
 * 边界：不渲染 UI、不访问 DOM；状态由 useWorkbench 组合，不访问文件/存储、不发起模型调用。
 * 失败模式：错误归一为 {code, fix}，保留上次成功数据；卸载/重建调用 cancelQueries 中止在途请求。
 * 质量属性：FR-28、SEC-06、REL-05、MNT-01、PERF-03。
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { UiApi } from "./api";
import type { ProposalDto, RecallTraceDto, SearchResultDto, StatusDto } from "../shared/dto";
import { MAX_QUERY_CHARS } from "../contracts/constants";
import { isDocumentSourceType } from "../shared/document-source";
import type { ErrorInfo } from "./views/ErrorBox";
import type { WorkbenchTabId } from "./views/WorkbenchChrome";
import { cancelController, isAbort, toErrorInfo } from "./workbench-utils";

export interface UseQueryOpsOptions {
  api: UiApi;
  aliveRef: { current: boolean };
  maxResults: number;
  tab: WorkbenchTabId;
  setTab: (tab: WorkbenchTabId) => void;
  status: StatusDto | null;
}

export function useQueryOps(opts: UseQueryOpsOptions) {
  const { api, aliveRef, maxResults, tab, setTab, status } = opts;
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
    [api, recallLimit, aliveRef],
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
    [api, proposalLimit, aliveRef],
  );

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maxResults]);

  const changeSearchLimit = (next: number): void => {
    const clamped = Math.max(1, Math.min(next, maxResults));
    setSearchLimit(clamped);
    if (lastQuery && (searchResult !== null || searchErr !== null || searchLoading)) {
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

  // 状态刷新发现当前所选自定义知识库已被移除时：检索范围自动回退到“全部”并重跑检索，
  // 召回/提案的陈旧知识库筛选同步回退到“全部”，避免下拉框停在已不存在的选项上。
  useEffect(() => {
    const kbs = status?.knowledgeBases;
    if (!kbs) return;
    const exists = (id: string): boolean => kbs.some((kb) => kb.id === id);
    if (kbFilter !== "all" && !exists(kbFilter)) {
      setKbFilter("all");
      if (lastQuery && (searchResult !== null || searchErr !== null || searchLoading)) {
        void runSearch(undefined, { query: lastQuery, limit: searchLimit, kb: "all" });
      }
    }
    if (recallKbFilter !== "all" && !exists(recallKbFilter)) setRecallKbFilter("all");
    if (proposalKbFilter !== "all" && !exists(proposalKbFilter)) setProposalKbFilter("all");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, kbFilter, recallKbFilter, proposalKbFilter]);

  const changeRecallLimit = (next: number): void => {
    setRecallLimit(next);
    void loadRecall(next);
  };

  const changeProposalLimit = (next: number): void => {
    setProposalLimit(next);
    void loadProposals(next);
  };

  const cancelQueries = useCallback(() => {
    cancelController(searchAbort);
    cancelController(recallAbort);
    cancelController(proposalAbort);
  }, []);

  return {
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
    retrySearch: () => void runSearch(undefined, { query: lastQuery || query, limit: searchLimit }),
    recall,
    recallErr,
    recallLoading,
    recallLimit,
    loadRecall,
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
    loadProposals,
    changeProposalLimit,
    statusFilter,
    setStatusFilter,
    kindFilter,
    setKindFilter,
    proposalKbFilter,
    setProposalKbFilter,
    retryProposals: () => void loadProposals(),
    cancelQueries,
  };
}
