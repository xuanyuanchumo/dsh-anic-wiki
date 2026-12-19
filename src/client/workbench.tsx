/**
 * Anic Wiki 只读工作台：状态 / 证据检索 / 最近召回 / 提案清单四个页签。
 * 职责：加载态、空态、错误态（code+fix）、降级态可见；定时刷新仅状态；AbortController 取消过期请求；
 *       键盘可切换页签（roving tabIndex）、刷新保留旧数据、读取上次结果高亮关键词。
 * 边界：只调用 UiApi 的同源只读 GET；无写入/审批/删除按钮（仅本地复制引用）；不 import node:*。
 * 失败模式：接口错误显示 code 与可执行 fix，不显示堆栈；卸载清理定时器、可见性监听与在途请求。
 * 质量属性：FR-28、SEC-06、REL-05、MNT-01、RD-04。
 */
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import styles from "./workbench.module.css";
import { createUiApi, resolveUiPrefix, UiApiError, type UiFetcher } from "./api";
import type { ProposalDto, RecallTraceDto, SearchResultDto, StatusDto } from "../shared/dto";
import {
  MAX_QUERY_CHARS,
  UI_MAX_SEARCH_RESULTS,
  UI_REFRESH_INTERVAL_MS,
} from "../contracts/constants";
import {
  ProposalsPanel,
  RecallPanel,
  SearchPanel,
  StatusPanel,
  type ErrorInfo,
} from "./views/panels";
import { WorkbenchHeader, WorkbenchTabs, type WorkbenchTabId } from "./views/WorkbenchChrome";

export interface WorkbenchProps {
  prefix?: string;
  refreshIntervalMs?: number;
  maxSearchResults?: number;
  fetcher?: UiFetcher;
}

export type { ErrorInfo };

type Tab = WorkbenchTabId;

const RECALL_LIMIT_OPTIONS = [5, 10];
const PROPOSAL_LIMIT_OPTIONS = [20, 50];

function toErrorInfo(err: unknown): ErrorInfo {
  if (err instanceof UiApiError) return { code: err.code, text: err.message, fix: err.fix };
  if (err instanceof Error && err.name === "AbortError")
    return { code: "ABORTED", text: "请求已取消", fix: "重新加载" };
  return {
    code: "AW_INTERNAL",
    text: "工作台遇到未预期错误",
    fix: "点击刷新；若持续失败请查看宿主日志",
  };
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

function clampMaxResults(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return UI_MAX_SEARCH_RESULTS;
  return Math.max(1, Math.min(UI_MAX_SEARCH_RESULTS, Math.floor(value)));
}

function clockNow(): string {
  try {
    return new Date().toLocaleTimeString("zh-CN", { hour12: false });
  } catch {
    return "";
  }
}

export function Workbench(props: WorkbenchProps = {}) {
  const refreshMs = props.refreshIntervalMs ?? UI_REFRESH_INTERVAL_MS;
  const maxResults = clampMaxResults(props.maxSearchResults);
  const api = useMemo(
    () => createUiApi(props.prefix ?? resolveUiPrefix(), props.fetcher),
    [props.prefix, props.fetcher],
  );
  const [tab, setTab] = useState<Tab>("status");

  const [status, setStatus] = useState<StatusDto | null>(null);
  const [statusErr, setStatusErr] = useState<ErrorInfo | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusUpdatedAt, setStatusUpdatedAt] = useState<string | null>(null);
  const [manualRefreshing, setManualRefreshing] = useState(false);
  const statusAbort = useRef<AbortController | null>(null);

  const [query, setQuery] = useState("");
  const [searchLimit, setSearchLimit] = useState(() => Math.min(5, maxResults));
  const [lastQuery, setLastQuery] = useState("");
  const [searchResult, setSearchResult] = useState<SearchResultDto | null>(null);
  const [searchErr, setSearchErr] = useState<ErrorInfo | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchAbort = useRef<AbortController | null>(null);

  const [recall, setRecall] = useState<RecallTraceDto | null>(null);
  const [recallErr, setRecallErr] = useState<ErrorInfo | null>(null);
  const [recallLoading, setRecallLoading] = useState(false);
  const [recallLimit, setRecallLimit] = useState(5);
  const [routeFilter, setRouteFilter] = useState("all");
  const recallAbort = useRef<AbortController | null>(null);

  const [proposals, setProposals] = useState<ProposalDto | null>(null);
  const [proposalErr, setProposalErr] = useState<ErrorInfo | null>(null);
  const [proposalLoading, setProposalLoading] = useState(false);
  const [proposalLimit, setProposalLimit] = useState(20);
  const [statusFilter, setStatusFilter] = useState("all");
  const [kindFilter, setKindFilter] = useState("all");
  const proposalAbort = useRef<AbortController | null>(null);

  const loadStatus = useCallback(
    async (showLoading = true) => {
      statusAbort.current?.abort();
      const ac = new AbortController();
      statusAbort.current = ac;
      if (showLoading) setStatusLoading(true);
      try {
        const dto = await api.status(ac.signal);
        if (ac.signal.aborted) return;
        setStatus(dto);
        setStatusErr(null);
        setStatusUpdatedAt(clockNow());
      } catch (err) {
        if (isAbort(err) || ac.signal.aborted) return;
        setStatusErr(toErrorInfo(err));
      } finally {
        if (!ac.signal.aborted && showLoading) setStatusLoading(false);
      }
    },
    [api],
  );

  const loadRecall = useCallback(
    async (limit: number = recallLimit) => {
      recallAbort.current?.abort();
      const ac = new AbortController();
      recallAbort.current = ac;
      setRecallLoading(true);
      try {
        const dto = await api.recall(limit, ac.signal);
        if (ac.signal.aborted) return;
        setRecall(dto);
        setRecallErr(null);
      } catch (err) {
        if (isAbort(err) || ac.signal.aborted) return;
        setRecallErr(toErrorInfo(err));
      } finally {
        if (!ac.signal.aborted) setRecallLoading(false);
      }
    },
    [api, recallLimit],
  );

  const loadProposals = useCallback(
    async (limit: number = proposalLimit) => {
      proposalAbort.current?.abort();
      const ac = new AbortController();
      proposalAbort.current = ac;
      setProposalLoading(true);
      try {
        const dto = await api.proposals(limit, ac.signal);
        if (ac.signal.aborted) return;
        setProposals(dto);
        setProposalErr(null);
      } catch (err) {
        if (isAbort(err) || ac.signal.aborted) return;
        setProposalErr(toErrorInfo(err));
      } finally {
        if (!ac.signal.aborted) setProposalLoading(false);
      }
    },
    [api, proposalLimit],
  );

  // 初始加载 + 周期刷新状态（只刷新状态，页面隐藏时跳过；卸载时中止所有在途请求）
  useEffect(() => {
    const abortAll = () => {
      statusAbort.current?.abort();
      searchAbort.current?.abort();
      recallAbort.current?.abort();
      proposalAbort.current?.abort();
    };
    void loadStatus(true);
    const onVisible = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        void loadStatus(false);
      }
    };
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", onVisible);
    }
    const timer =
      refreshMs > 0
        ? setInterval(() => {
            if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
            void loadStatus(false);
          }, refreshMs)
        : null;
    return () => {
      if (timer !== null) clearInterval(timer);
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", onVisible);
      }
      abortAll();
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
    overrides?: { query?: string; limit?: number },
  ): Promise<void> => {
    e?.preventDefault();
    const raw = overrides?.query ?? query;
    const q = raw.trim();
    if (!q) {
      setSearchErr({
        code: "AW_BAD_REQUEST",
        text: "请输入检索词",
        fix: "输入 1–500 字符的关键词后点击搜索",
      });
      setSearchResult(null);
      setLastQuery("");
      return Promise.resolve();
    }
    if (q.length > MAX_QUERY_CHARS) {
      setSearchErr({
        code: "AW_BAD_REQUEST",
        text: `检索词超过 ${MAX_QUERY_CHARS} 字符`,
        fix: "缩短关键词后重试",
      });
      setSearchResult(null);
      return Promise.resolve();
    }
    const limit = Math.max(1, Math.min(overrides?.limit ?? searchLimit, maxResults));
    searchAbort.current?.abort();
    const ac = new AbortController();
    searchAbort.current = ac;
    setSearchLoading(true);
    setSearchErr(null);
    if (q !== lastQuery) {
      setLastQuery(q);
      setSearchResult(null);
    }
    return api
      .search(q, limit, ac.signal)
      .then((dto) => {
        if (ac.signal.aborted) return;
        setSearchResult(dto);
      })
      .catch((err: unknown) => {
        if (isAbort(err) || ac.signal.aborted) return;
        setSearchErr(toErrorInfo(err));
      })
      .finally(() => {
        if (!ac.signal.aborted) setSearchLoading(false);
      });
  };

  const changeSearchLimit = (next: number) => {
    const clamped = Math.max(1, Math.min(next, maxResults));
    setSearchLimit(clamped);
    if (lastQuery && searchResult !== null)
      void runSearch(undefined, { query: lastQuery, limit: clamped });
  };

  const changeRecallLimit = (next: number) => {
    setRecallLimit(next);
    void loadRecall(next);
  };

  const changeProposalLimit = (next: number) => {
    setProposalLimit(next);
    void loadProposals(next);
  };

  const refreshAll = async () => {
    setManualRefreshing(true);
    const tasks: Array<Promise<unknown>> = [loadStatus(false)];
    if (tab === "recall" || recall !== null) tasks.push(loadRecall());
    if (tab === "proposals" || proposals !== null) tasks.push(loadProposals());
    if (lastQuery && (searchResult !== null || searchErr !== null)) {
      tasks.push(runSearch(undefined, { query: lastQuery, limit: searchLimit }));
    }
    try {
      await Promise.all(tasks);
    } finally {
      setManualRefreshing(false);
    }
  };

  return (
    <section
      data-anic-wiki="1"
      data-conversation-composer-overlay=""
      className={styles.root}
      aria-label="Anic Wiki 工作台"
      aria-busy={manualRefreshing}
    >
      <WorkbenchHeader
        prefix={api.prefix}
        updatedAt={statusUpdatedAt}
        refreshing={manualRefreshing}
        onRefresh={() => void refreshAll()}
      />

      {status && status.degraded.length > 0 ? (
        <div className={styles.banner} role="status">
          降级状态：{status.degraded.join("、")}
        </div>
      ) : null}

      <WorkbenchTabs tab={tab} onTabChange={setTab} />

      {tab === "status" ? (
        <StatusPanel
          status={status}
          err={statusErr}
          loading={statusLoading}
          updatedAt={statusUpdatedAt}
          onRetry={() => void loadStatus(status === null)}
        />
      ) : null}
      {tab === "search" ? (
        <SearchPanel
          query={query}
          onQueryChange={setQuery}
          limit={searchLimit}
          maxResults={maxResults}
          onLimitChange={changeSearchLimit}
          onSubmit={runSearch}
          loading={searchLoading}
          result={searchResult}
          explainQuery={lastQuery}
          err={searchErr}
          onRetry={() =>
            void runSearch(undefined, { query: lastQuery || query, limit: searchLimit })
          }
        />
      ) : null}
      {tab === "recall" ? (
        <RecallPanel
          recall={recall}
          err={recallErr}
          loading={recallLoading}
          limit={recallLimit}
          limitOptions={RECALL_LIMIT_OPTIONS}
          onLimitChange={changeRecallLimit}
          routeFilter={routeFilter}
          onRouteFilterChange={setRouteFilter}
          onRetry={() => void loadRecall()}
        />
      ) : null}
      {tab === "proposals" ? (
        <ProposalsPanel
          proposals={proposals}
          err={proposalErr}
          loading={proposalLoading}
          limit={proposalLimit}
          limitOptions={PROPOSAL_LIMIT_OPTIONS}
          onLimitChange={changeProposalLimit}
          statusFilter={statusFilter}
          onStatusFilterChange={setStatusFilter}
          kindFilter={kindFilter}
          onKindFilterChange={setKindFilter}
          onRetry={() => void loadProposals()}
        />
      ) : null}

      <footer className={styles.subtle}>
        只读视图：不提供写入、审批或删除操作；写入请通过工具与宿主审批通道。
      </footer>
    </section>
  );
}
