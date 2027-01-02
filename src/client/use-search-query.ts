/**
 * 工作台检索域 Hook（v0.14.0 从 use-query-ops 拆分）：统一检索状态、范围过滤、服务端分页与懒加载。
 * 职责：同源只读 search API、AbortController 取消过期请求、上限热收缩重跑、跨视图检索直达。
 * 边界：不渲染 UI、不访问 DOM；召回/提案域不在此处；不发起模型调用。
 * 失败模式：错误归一为 {code, fix}，保留上次成功数据；卸载/重建调用 cancelSearch 中止在途请求。
 * 质量属性：FR-28、FR-84、SEC-06、REL-05、MNT-01、PERF-03。
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { SearchContextFilters, UiApi } from "./api";
import type { SearchResultDto } from "../shared/dto";
import { hasSearchContext, normalizeSearchContext, searchContextKey } from "./search-context";
import { MAX_QUERY_CHARS } from "../contracts/constants";
import { isDocumentSourceType } from "../shared/document-source";
import { isPageType } from "../shared/page-types";
import type { ErrorInfo } from "./views/ErrorBox";
import type { WorkbenchTabId } from "./views/WorkbenchChrome";
import { cancelController, isAbort, toErrorInfo } from "./workbench-utils";

export interface UseSearchQueryOptions {
  api: UiApi;
  aliveRef: { current: boolean };
  maxResults: number;
  setTab: (tab: WorkbenchTabId) => void;
  kbs: readonly { id: string }[] | undefined;
}

export function useSearchQuery(opts: UseSearchQueryOptions) {
  const { api, aliveRef, maxResults, setTab, kbs } = opts;
  const [query, setQuery] = useState("");
  const [searchLimit, setSearchLimit] = useState(() => Math.min(5, maxResults));
  const [kbFilter, setKbFilter] = useState("all");
  const [sourceTypeFilter, setSourceTypeFilter] = useState("all");
  const [pageTypeFilter, setPageTypeFilter] = useState("all");
  const [searchContext, setSearchContext] = useState<SearchContextFilters>({});
  const [lastQuery, setLastQuery] = useState("");
  const [searchPage, setSearchPage] = useState(1);
  const [searchResult, setSearchResult] = useState<SearchResultDto | null>(null);
  const [searchErr, setSearchErr] = useState<ErrorInfo | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);
  const searchAbort = useRef<AbortController | null>(null);
  /** 上次成功结果对应的检索范围（kb|sourceType|pageType|上下文），用于切换范围后阻止展示陈旧结果。 */
  const searchResultScopeRef = useRef("all|all|all||||");

  const runSearch = (
    e?: FormEvent,
    overrides?: {
      query?: string;
      limit?: number;
      kb?: string;
      sourceType?: string;
      pageType?: string;
      page?: number;
      context?: SearchContextFilters;
    },
  ): Promise<void> => {
    e?.preventDefault();
    const raw = overrides?.query ?? query;
    const q = raw.trim();
    const scope = overrides?.kb ?? kbFilter;
    const kb = scope !== "all" ? scope : undefined;
    const sourceScope = overrides?.sourceType ?? sourceTypeFilter;
    const sourceType = isDocumentSourceType(sourceScope) ? sourceScope : undefined;
    const pageScope = overrides?.pageType ?? pageTypeFilter;
    const pageType = isPageType(pageScope) ? pageScope : undefined;
    const context = normalizeSearchContext(overrides?.context ?? searchContext);
    const page = Math.max(1, Math.floor(overrides?.page ?? 1));
    const reject = (text: string, fix: string): Promise<void> => {
      cancelController(searchAbort);
      setSearchLoading(false);
      setSearchErr({ code: "AW_BAD_REQUEST", text, fix });
      setSearchResult(null);
      searchResultScopeRef.current = "";
      setLastQuery("");
      setSearchPage(1);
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
    const scopeKey = `${scope}|${sourceScope}|${pageScope}|${searchContextKey(context)}`;
    if (q !== lastQuery || scopeKey !== searchResultScopeRef.current) setSearchResult(null);
    const apiContext = hasSearchContext(context) ? context : undefined;
    const request =
      page > 1
        ? api.search(q, limit, ac.signal, kb, sourceType, page, pageType, apiContext)
        : api.search(q, limit, ac.signal, kb, sourceType, undefined, pageType, apiContext);
    return request
      .then((dto) => {
        if (!ac.signal.aborted && aliveRef.current) {
          searchResultScopeRef.current = scopeKey;
          setSearchResult(dto);
          setSearchPage(dto.pagination?.page ?? page);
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
      void runSearch(undefined, { query: lastQuery, limit: clamped, page: searchPage });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maxResults]);

  const changeSearchLimit = (next: number): void => {
    const clamped = Math.max(1, Math.min(next, maxResults));
    setSearchLimit(clamped);
    if (lastQuery && (searchResult !== null || searchErr !== null || searchLoading)) {
      void runSearch(undefined, { query: lastQuery, limit: clamped, page: 1 });
    }
  };

  const changeKbFilter = (next: string): void => {
    setKbFilter(next);
    if (lastQuery && (searchResult !== null || searchErr !== null || searchLoading)) {
      void runSearch(undefined, { query: lastQuery, limit: searchLimit, kb: next, page: 1 });
    }
  };

  const changeSourceTypeFilter = (next: string): void => {
    setSourceTypeFilter(next);
    if (lastQuery && (searchResult !== null || searchErr !== null || searchLoading)) {
      void runSearch(undefined, {
        query: lastQuery,
        limit: searchLimit,
        sourceType: next,
        page: 1,
      });
    }
  };

  const changePageTypeFilter = (next: string): void => {
    setPageTypeFilter(next);
    if (lastQuery && (searchResult !== null || searchErr !== null || searchLoading)) {
      void runSearch(undefined, {
        query: lastQuery,
        limit: searchLimit,
        pageType: next,
        page: 1,
      });
    }
  };

  /** 更新显式适用性上下文草稿；由搜索提交/范围切换/翻页沿用，不在每次键入时发请求。 */
  const changeSearchContext = (next: SearchContextFilters): void => setSearchContext(next);

  /** 清除全部上下文；已有检索/错误/在途请求时以空上下文从第 1 页重跑。 */
  const clearSearchContext = (): void => {
    setSearchContext({});
    if (lastQuery && (searchResult !== null || searchErr !== null || searchLoading)) {
      void runSearch(undefined, {
        query: lastQuery,
        limit: searchLimit,
        kb: kbFilter,
        sourceType: sourceTypeFilter,
        pageType: pageTypeFilter,
        page: 1,
        context: {},
      });
    }
  };

  const changeSearchPage = (next: number): void => {
    const page = Math.max(1, Math.floor(next));
    if (!lastQuery || page === searchPage) return;
    void runSearch(undefined, { query: lastQuery, limit: searchLimit, page });
  };

  /** 从状态页知识库卡片直达检索页并带入该知识库范围。 */
  const searchInKb = (kbId: string): void => {
    setTab("search");
    changeKbFilter(kbId);
  };

  /** 从提案等业务视图以指定词/知识库发起新检索（跨视图联动）。 */
  const searchFor = (text: string, kbId?: string): void => {
    const q = text.trim();
    if (!q) return;
    const nextKb = kbId ?? "all";
    setTab("search");
    setKbFilter(nextKb);
    setQuery(q);
    void runSearch(undefined, { query: q, limit: searchLimit, kb: nextKb, page: 1 });
  };

  // 状态刷新发现当前所选自定义知识库已被移除时：范围回退到“全部”并重跑当前检索。
  useEffect(() => {
    if (!kbs) return;
    if (kbFilter === "all" || kbs.some((kb) => kb.id === kbFilter)) return;
    setKbFilter("all");
    if (lastQuery && (searchResult !== null || searchErr !== null || searchLoading)) {
      void runSearch(undefined, { query: lastQuery, limit: searchLimit, kb: "all", page: 1 });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kbs, kbFilter]);

  const cancelSearch = useCallback(() => cancelController(searchAbort), []);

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
    pageTypeFilter,
    changePageTypeFilter,
    searchContext,
    changeSearchContext,
    clearSearchContext,
    searchPage,
    changeSearchPage,
    searchInKb,
    searchFor,
    runSearch,
    changeSearchLimit,
    retrySearch: () =>
      void runSearch(undefined, {
        query: lastQuery || query,
        limit: searchLimit,
        page: searchPage,
      }),
    cancelSearch,
  };
}
