/**
 * 检索视图：关键词表单、结果上限选择、降级/截断提示、关键词高亮与引用复制。
 * 边界：仅只读 GET；复制只写系统剪贴板（不写插件/会话状态）。
 * 质量属性：FR-28、SEC-06、RD-04。
 */
import { useState, type FormEvent } from "react";
import styles from "../workbench.module.css";
import chrome from "./chrome.module.css";
import type { SearchResultDto } from "../../shared/dto";
import type { SearchContextFilters as SearchContextValue } from "../api-types";
import type { DocumentSourceType } from "../../shared/document-source";
import { describeDocumentSource, documentSourceTypeLabel } from "../../shared/document-source";
import { MAX_QUERY_CHARS } from "../../contracts/constants";
import { PAGE_TYPE_LABELS, type PageTypeDto } from "../../shared/page-types";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import { Icon } from "./Icon";
import { Pager } from "./Pager";
import { SearchContextFilters } from "./SearchContextFilters";
import { SearchScopeFilters } from "./SearchScopeFilters";
import { SearchWikiHits } from "./SearchWikiHits";
import { copyToClipboard, highlightParts } from "./format";

export interface SearchPanelProps {
  idPrefix?: string;
  query: string;
  onQueryChange: (value: string) => void;
  limit: number;
  maxResults: number;
  onLimitChange: (limit: number) => void;
  onSubmit: (e?: FormEvent) => void;
  loading: boolean;
  result: SearchResultDto | null;
  explainQuery: string;
  err: ErrorInfo | null;
  onRetry: () => void;
  kbFilter?: string;
  kbOptions?: ReadonlyArray<{ id: string; label: string }>;
  onKbFilterChange?: (kb: string) => void;
  sourceTypeFilter?: string;
  onSourceTypeFilterChange?: (sourceType: string) => void;
  /** Wiki 页面类型筛选（v0.19.0；旧 Host 可缺省）。 */
  pageTypeFilter?: string;
  onPageTypeFilterChange?: (pageType: string) => void;
  /** 显式适用性上下文（v0.20.0 FR-93：语言/版本/环境/时点；旧 Host 可缺省）。 */
  contextFilters?: SearchContextValue;
  onContextFiltersChange?: (next: SearchContextValue) => void;
  onContextClear?: () => void;
  /** 定位到知识库阅读器中的对应文档片段（v0.8.0；旧 Host 结果缺 kbId 或知识库不可用时隐藏入口）。 */
  onOpenSource?: (kbId: string, docId: string, chunkId: number) => void;
  /** 打开 Wiki 页面命中（v0.14.0 统一检索：页面命中直达知识库阅读器）。 */
  onOpenPage?: (kbId: string, pageId: string) => void;
  /** 证据结果翻页（v0.14.0；旧 Host 缺省 pagination 时隐藏分页）。 */
  onPageChange?: (page: number) => void;
}

function limitOptions(maxResults: number, current: number): number[] {
  const base = [3, 5, 10].filter((n) => n <= maxResults);
  const all = base.includes(maxResults) ? base : [...base, maxResults];
  const withCurrent = all.includes(current) ? all : [...all, current];
  return Array.from(new Set(withCurrent)).sort((a, b) => a - b);
}

export function SearchPanel(props: SearchPanelProps) {
  const {
    idPrefix = "awiki",
    query,
    onQueryChange,
    limit,
    maxResults,
    onLimitChange,
    onSubmit,
    loading,
    result,
    explainQuery,
    err,
    onRetry,
    kbFilter = "all",
    kbOptions = [],
    onKbFilterChange,
    sourceTypeFilter = "all",
    onSourceTypeFilterChange,
    pageTypeFilter = "all",
    onPageTypeFilterChange,
    contextFilters = {},
    onContextFiltersChange,
    onContextClear,
    onOpenSource,
    onOpenPage,
    onPageChange,
  } = props;
  const [copyState, setCopyState] = useState<{
    key: string;
    ok: boolean;
    result: SearchResultDto;
    explainQuery: string;
  } | null>(null);
  const panelId = `${idPrefix}-panel-search`;
  const hintId = `${panelId}-hint`;
  const options = limitOptions(maxResults, limit);
  const chars = Array.from(query).length;
  const overLimit = chars > MAX_QUERY_CHARS;
  const activeKbLabel = kbOptions.find((kb) => kb.id === kbFilter)?.label ?? "全部知识库";
  const activeSourceLabel =
    sourceTypeFilter === "all"
      ? "全部来源"
      : documentSourceTypeLabel(sourceTypeFilter as DocumentSourceType);
  const activePageTypeLabel =
    pageTypeFilter === "all"
      ? "全部类型"
      : (PAGE_TYPE_LABELS[pageTypeFilter as PageTypeDto] ?? "全部类型");
  const currentResult =
    !loading &&
    result &&
    (result.items.length > 0 ||
      (result.wikiItems?.length ?? 0) > 0 ||
      result.pagination !== undefined)
      ? result
      : null;
  const wikiItems = !loading && result?.wikiItems ? result.wikiItems : [];
  const wikiEnabled = result?.wikiItems !== undefined;
  const appliedContext = [
    result?.wikiQueryContext?.language ? `语言 ${result.wikiQueryContext.language}` : "",
    result?.wikiQueryContext?.version ? `版本 ${result.wikiQueryContext.version}` : "",
    result?.wikiQueryContext?.environment ? `环境 ${result.wikiQueryContext.environment}` : "",
    result?.wikiAsOf ? `时点 ${result.wikiAsOf}` : "",
  ].filter(Boolean);
  const emptyCurrentPage = Boolean(
    result?.pagination?.hasPrev && result.items.length === 0 && wikiItems.length === 0,
  );
  // 按当前结果对象与查询词派生反馈，不再用 effect 重置：避免异步剪贴板写入与结果到达后的
  // 被动 effect 竞态把刚出现的「已复制」清空，同时迟到解决的旧复制不会污染新结果。
  const activeCopy =
    copyState && copyState.result === result && copyState.explainQuery === explainQuery
      ? copyState
      : null;

  const copyRef = async (
    key: string,
    ref: string,
    targetResult: SearchResultDto,
    targetQuery: string,
  ) => {
    const ok = await copyToClipboard(ref);
    setCopyState({ key, ok, result: targetResult, explainQuery: targetQuery });
  };

  return (
    <div
      className={styles.panel}
      id={panelId}
      role="tabpanel"
      tabIndex={-1}
      aria-labelledby={`${idPrefix}-tab-search`}
      aria-busy={loading}
    >
      <form className={styles.form} onSubmit={onSubmit}>
        <div className={styles.searchField}>
          <Icon name="search" size={15} className={styles.searchIcon} />
          <input
            className={styles.input}
            type="search"
            aria-label="检索证据"
            placeholder="输入关键词，例如：预算 延迟"
            aria-describedby={hintId}
            aria-invalid={overLimit || undefined}
            autoComplete="off"
            spellCheck={false}
            enterKeyHint="search"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
          />
        </div>
        <SearchScopeFilters
          kbFilter={kbFilter}
          kbOptions={kbOptions}
          {...(onKbFilterChange ? { onKbFilterChange } : {})}
          sourceTypeFilter={sourceTypeFilter}
          {...(onSourceTypeFilterChange ? { onSourceTypeFilterChange } : {})}
          pageTypeFilter={pageTypeFilter}
          {...(onPageTypeFilterChange ? { onPageTypeFilterChange } : {})}
        />
        {onContextFiltersChange ? (
          <SearchContextFilters
            value={contextFilters}
            onChange={onContextFiltersChange}
            {...(onContextClear ? { onClear: onContextClear } : {})}
          />
        ) : null}
        <select
          className={styles.select}
          aria-label="结果上限"
          value={limit}
          onChange={(e) => onLimitChange(Number(e.target.value))}
        >
          {options.map((n) => (
            <option key={n} value={n}>
              {n} 条
            </option>
          ))}
        </select>
        <button
          type="submit"
          className={`${chrome.button} ${chrome.buttonPrimary}`}
          disabled={loading}
        >
          {loading ? "检索中…" : "搜索"}
        </button>
      </form>
      <div
        id={hintId}
        className={overLimit ? `${styles.subtle} ${styles.counterOver}` : styles.subtle}
      >
        {chars}/{MAX_QUERY_CHARS} 字符{overLimit ? "（超出上限）" : ""} · 同源只读检索，结果最多{" "}
        {maxResults} 条
      </div>
      <span className={styles.srOnly} role="status" aria-live="polite">
        {activeCopy
          ? activeCopy.ok
            ? `已复制 ${activeCopy.key}`
            : `复制失败 ${activeCopy.key}`
          : ""}
      </span>
      {err ? <ErrorBox err={err} onRetry={onRetry} /> : null}
      {loading ? <div className={styles.empty}>检索中…</div> : null}
      {!loading && result && result.degradedReasons.length > 0 ? (
        <div className={styles.banner}>降级原因：{result.degradedReasons.join("、")}</div>
      ) : null}
      {!loading && result && result.items.length === 0 && wikiItems.length === 0 ? (
        <div className={styles.empty}>
          <span>
            {emptyCurrentPage
              ? "本页没有匹配结果，可返回上一页。"
              : wikiEnabled
                ? "没有匹配的页面或证据片段。"
                : "没有匹配的证据片段。"}
          </span>{" "}
          <span>当前知识库范围：{activeKbLabel}。</span>{" "}
          <span>当前来源范围：{activeSourceLabel}。</span>
          {onPageTypeFilterChange ? <span> 当前页面类型：{activePageTypeLabel}。</span> : null}
        </div>
      ) : null}
      {wikiEnabled && result && !loading ? (
        <SearchWikiHits
          result={result}
          wikiItems={wikiItems}
          wikiEnabled={wikiEnabled}
          kbFilter={kbFilter}
          kbOptions={kbOptions}
          {...(onOpenPage ? { onOpenPage } : {})}
        />
      ) : null}
      {wikiEnabled && result && !loading && wikiItems.length === 0 && result.items.length > 0 ? (
        <div className={styles.subtle}>Wiki 页面命中 0 条；以下为证据片段结果。</div>
      ) : null}
      {currentResult ? (
        <>
          {currentResult.items.length > 0 ? (
            <div className={styles.resultSummary} aria-live="polite">
              <span>
                {wikiEnabled
                  ? `返回 ${currentResult.items.length} 条证据结果 · 页面命中 ${wikiItems.length} 条`
                  : `返回 ${currentResult.items.length} 条结果`}
              </span>
              <span>知识库范围：{activeKbLabel}</span>
              <span>来源范围：{activeSourceLabel}</span>
              {onPageTypeFilterChange ? <span>页面类型：{activePageTypeLabel}</span> : null}
            </div>
          ) : null}
          {currentResult.items.length > 0 ? (
            <ul className={styles.list}>
              {currentResult.items.map((it) => {
                const key = `${it.docId}#${it.chunkId}`;
                const ref = `[kb:${it.docId}#${it.chunkId}]`;
                const parts = highlightParts(it.snippet, explainQuery);
                const sourceKbId =
                  it.kbId && onOpenSource && kbOptions.some((kb) => kb.id === it.kbId)
                    ? it.kbId
                    : null;
                return (
                  <li key={key} className={styles.item}>
                    <div className={styles.itemHead}>
                      <span className={styles.mono}>{ref}</span>
                      <span className={styles.itemActions}>
                        <span className={styles.badge}>score {it.score.toFixed(3)}</span>
                        {sourceKbId ? (
                          <button
                            type="button"
                            className={chrome.smallButton}
                            aria-label={`定位原文 ${ref}`}
                            title="在知识库阅读器中打开对应文档片段"
                            onClick={() => onOpenSource?.(sourceKbId, it.docId, it.chunkId)}
                          >
                            定位原文
                          </button>
                        ) : null}
                        <button
                          type="button"
                          className={chrome.smallButton}
                          aria-label={`复制引用 ${ref}`}
                          onClick={() => void copyRef(key, ref, currentResult, explainQuery)}
                        >
                          {activeCopy?.key === key
                            ? activeCopy.ok
                              ? "已复制"
                              : "复制失败"
                            : "复制引用"}
                        </button>
                      </span>
                    </div>
                    <div className={styles.subtle}>
                      {it.headingPath || "正文"} · 偏移 {it.offsets.start}–{it.offsets.end} · 来源：
                      {describeDocumentSource(it.sourceType, it.sourceMeta)}
                    </div>
                    <div className={styles.snippet}>
                      {parts.map((p, i) =>
                        p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>,
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : null}
          <Pager
            label="检索证据分页"
            pagination={currentResult.pagination}
            loading={loading}
            onChange={onPageChange}
          />
        </>
      ) : null}
      {!loading && result && appliedContext.length > 0 && wikiItems.length === 0 ? (
        <div className={styles.subtle}>
          查询上下文：{appliedContext.join(" · ")}（仅作用于 Wiki 页面命中）
        </div>
      ) : null}
      {!loading && result?.truncated && !result.pagination ? (
        <div className={styles.subtle}>仅显示前 {currentResult?.items.length ?? 0} 条结果。</div>
      ) : null}
    </div>
  );
}
