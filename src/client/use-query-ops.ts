/**
 * 工作台查询域 Hook：组合检索、召回追踪与提案列表（v0.14.0 检索域拆至 use-search-query）。
 * 职责：召回/提案的服务端分页与筛选、AbortController 取消过期请求、跨视图联动。
 * 边界：不渲染 UI、不访问 DOM；不访问文件/存储、不发起模型调用。
 * 失败模式：错误归一为 {code, fix}，保留上次成功数据；卸载/重建调用 cancelQueries 中止在途请求。
 * 质量属性：FR-28、FR-84、SEC-06、REL-05、MNT-01、PERF-03。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { UiApi } from "./api";
import type { ProposalDto, RecallTraceDto, StatusDto } from "../shared/dto";
import type { ErrorInfo } from "./views/ErrorBox";
import type { WorkbenchTabId } from "./views/WorkbenchChrome";
import { cancelController, isAbort, toErrorInfo } from "./workbench-utils";
import { useSearchQuery } from "./use-search-query";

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
  const search = useSearchQuery({
    api,
    aliveRef,
    maxResults,
    setTab,
    kbs: status?.knowledgeBases,
  });

  const [recall, setRecall] = useState<RecallTraceDto | null>(null);
  const [recallErr, setRecallErr] = useState<ErrorInfo | null>(null);
  const [recallLoading, setRecallLoading] = useState(false);
  const [recallLimit, setRecallLimit] = useState(5);
  const [recallPage, setRecallPage] = useState(1);
  const [routeFilter, setRouteFilterState] = useState("all");
  const [recallKbFilter, setRecallKbFilterState] = useState("all");
  const recallAbort = useRef<AbortController | null>(null);

  const [proposals, setProposals] = useState<ProposalDto | null>(null);
  const [proposalErr, setProposalErr] = useState<ErrorInfo | null>(null);
  const [proposalLoading, setProposalLoading] = useState(false);
  const [proposalLimit, setProposalLimit] = useState(20);
  const [proposalPage, setProposalPage] = useState(1);
  const [statusFilter, setStatusFilterState] = useState("all");
  const [kindFilter, setKindFilterState] = useState("all");
  const [proposalKbFilter, setProposalKbFilterState] = useState("all");
  const proposalAbort = useRef<AbortController | null>(null);

  const loadRecall = useCallback(
    async (
      limit: number = recallLimit,
      page: number = recallPage,
      route: string = routeFilter,
      kb: string = recallKbFilter,
    ) => {
      cancelController(recallAbort);
      const ac = new AbortController();
      recallAbort.current = ac;
      setRecallLoading(true);
      try {
        const filters =
          route !== "all" || kb !== "all"
            ? {
                ...(route !== "all" ? { route } : {}),
                ...(kb !== "all" ? { kb } : {}),
              }
            : undefined;
        const dto =
          page > 1 || filters
            ? await api.recall(limit, ac.signal, page, filters)
            : await api.recall(limit, ac.signal);
        if (ac.signal.aborted || !aliveRef.current) return;
        setRecall(dto);
        setRecallPage(dto.pagination?.page ?? 1);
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
    [api, recallLimit, recallPage, routeFilter, recallKbFilter, aliveRef],
  );

  const loadProposals = useCallback(
    async (
      limit: number = proposalLimit,
      page: number = proposalPage,
      status: string = statusFilter,
      kind: string = kindFilter,
      kb: string = proposalKbFilter,
    ) => {
      cancelController(proposalAbort);
      const ac = new AbortController();
      proposalAbort.current = ac;
      setProposalLoading(true);
      try {
        const filters =
          status !== "all" || kind !== "all" || kb !== "all"
            ? {
                ...(status !== "all" ? { status } : {}),
                ...(kind !== "all" ? { kind } : {}),
                ...(kb !== "all" ? { kb } : {}),
              }
            : undefined;
        const dto =
          page > 1 || filters
            ? await api.proposals(limit, ac.signal, page, filters)
            : await api.proposals(limit, ac.signal);
        if (ac.signal.aborted || !aliveRef.current) return;
        setProposals(dto);
        setProposalPage(dto.pagination?.page ?? 1);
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
    [api, proposalLimit, proposalPage, statusFilter, kindFilter, proposalKbFilter, aliveRef],
  );

  // 懒加载：召回/提案仅在首次切到对应页签且无数据、无在途请求、无错误时触发
  useEffect(() => {
    if (tab === "recall" && recall === null && !recallLoading && !recallErr) void loadRecall();
    if (tab === "proposals" && proposals === null && !proposalLoading && !proposalErr) {
      void loadProposals();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, recall, recallLoading, recallErr, proposals, proposalLoading, proposalErr]);

  // 状态刷新发现当前所选自定义知识库已被移除时：召回/提案范围回退到“全部”并重跑。
  useEffect(() => {
    const kbs = status?.knowledgeBases;
    if (!kbs) return;
    const exists = (id: string): boolean => kbs.some((kb) => kb.id === id);
    if (recallKbFilter !== "all" && !exists(recallKbFilter)) {
      setRecallKbFilterState("all");
      if (recall !== null) void loadRecall(recallLimit, 1, routeFilter, "all");
    }
    if (proposalKbFilter !== "all" && !exists(proposalKbFilter)) {
      setProposalKbFilterState("all");
      if (proposals !== null) {
        void loadProposals(proposalLimit, 1, statusFilter, kindFilter, "all");
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, recallKbFilter, proposalKbFilter]);

  const changeRecallLimit = (next: number): void => {
    setRecallLimit(next);
    setRecallPage(1);
    void loadRecall(next, 1, routeFilter, recallKbFilter);
  };
  const changeRecallPage = (next: number): void => {
    const page = Math.max(1, Math.floor(next));
    setRecallPage(page);
    void loadRecall(recallLimit, page, routeFilter, recallKbFilter);
  };
  const setRouteFilter = (next: string): void => {
    setRouteFilterState(next);
    setRecallPage(1);
    if (recall !== null || recallErr !== null || recallLoading) {
      void loadRecall(recallLimit, 1, next, recallKbFilter);
    }
  };
  const setRecallKbFilter = (next: string): void => {
    setRecallKbFilterState(next);
    setRecallPage(1);
    if (recall !== null || recallErr !== null || recallLoading) {
      void loadRecall(recallLimit, 1, routeFilter, next);
    }
  };

  const changeProposalLimit = (next: number): void => {
    setProposalLimit(next);
    setProposalPage(1);
    void loadProposals(next, 1, statusFilter, kindFilter, proposalKbFilter);
  };
  const changeProposalPage = (next: number): void => {
    const page = Math.max(1, Math.floor(next));
    setProposalPage(page);
    void loadProposals(proposalLimit, page, statusFilter, kindFilter, proposalKbFilter);
  };
  const setStatusFilter = (next: string): void => {
    setStatusFilterState(next);
    setProposalPage(1);
    if (proposals !== null || proposalErr !== null || proposalLoading) {
      void loadProposals(proposalLimit, 1, next, kindFilter, proposalKbFilter);
    }
  };
  const setKindFilter = (next: string): void => {
    setKindFilterState(next);
    setProposalPage(1);
    if (proposals !== null || proposalErr !== null || proposalLoading) {
      void loadProposals(proposalLimit, 1, statusFilter, next, proposalKbFilter);
    }
  };
  const setProposalKbFilter = (next: string): void => {
    setProposalKbFilterState(next);
    setProposalPage(1);
    if (proposals !== null || proposalErr !== null || proposalLoading) {
      void loadProposals(proposalLimit, 1, statusFilter, kindFilter, next);
    }
  };

  const cancelQueries = useCallback(() => {
    search.cancelSearch();
    cancelController(recallAbort);
    cancelController(proposalAbort);
  }, [search.cancelSearch]);

  return {
    ...search,
    recall,
    recallErr,
    recallLoading,
    recallLimit,
    recallPage,
    loadRecall,
    changeRecallLimit,
    changeRecallPage,
    routeFilter,
    setRouteFilter,
    recallKbFilter,
    setRecallKbFilter,
    retryRecall: () => void loadRecall(recallLimit, recallPage, routeFilter, recallKbFilter),
    proposals,
    proposalErr,
    proposalLoading,
    proposalLimit,
    proposalPage,
    loadProposals,
    changeProposalLimit,
    changeProposalPage,
    statusFilter,
    setStatusFilter,
    kindFilter,
    setKindFilter,
    proposalKbFilter,
    setProposalKbFilter,
    retryProposals: () =>
      void loadProposals(proposalLimit, proposalPage, statusFilter, kindFilter, proposalKbFilter),
    cancelQueries,
  };
}
