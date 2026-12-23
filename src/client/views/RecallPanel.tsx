/**
 * 召回视图：最近 trace 列表、路由/知识库筛选、条数选择、token/延迟/丢弃面与检索详情展开。
 * 边界：仅展示 RecallTraceDto（无正文、仅哈希/页面 ID/计数）；不发起请求。
 * 质量属性：FR-28、FR-58、OBS-05、SEC-06。
 */
import styles from "../workbench.module.css";
import chrome from "./chrome.module.css";
import type { RecallTraceDto } from "../../shared/dto";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import { ROUTE_LABELS, labelOf } from "./format";

export interface RecallPanelProps {
  idPrefix?: string;
  recall: RecallTraceDto | null;
  err: ErrorInfo | null;
  loading: boolean;
  limit: number;
  limitOptions: number[];
  onLimitChange: (limit: number) => void;
  routeFilter: string;
  onRouteFilterChange: (route: string) => void;
  kbFilter?: string;
  kbOptions?: ReadonlyArray<{ id: string; label: string }>;
  onKbFilterChange?: (kb: string) => void;
  onRetry: () => void;
}

export function RecallPanel(props: RecallPanelProps) {
  const {
    idPrefix = "awiki",
    recall,
    err,
    loading,
    limit,
    limitOptions,
    onLimitChange,
    routeFilter,
    onRouteFilterChange,
    kbFilter = "all",
    kbOptions = [],
    onKbFilterChange,
    onRetry,
  } = props;
  const all = recall?.items ?? [];
  const items = all.filter(
    (it) =>
      (routeFilter === "all" || it.route === routeFilter) &&
      (kbFilter === "all" ||
        !it.kbScope ||
        it.kbScope.length === 0 ||
        it.kbScope.includes(kbFilter)),
  );
  return (
    <div
      className={styles.panel}
      id={`${idPrefix}-panel-recall`}
      role="tabpanel"
      tabIndex={-1}
      aria-labelledby={`${idPrefix}-tab-recall`}
      aria-busy={loading}
    >
      <div className={styles.toolbar}>
        <label className={styles.field}>
          <span className={styles.subtle}>条数</span>
          <select
            className={styles.select}
            aria-label="召回记录条数"
            value={limit}
            onChange={(e) => onLimitChange(Number(e.target.value))}
          >
            {limitOptions.map((n) => (
              <option key={n} value={n}>
                {n} 条
              </option>
            ))}
          </select>
        </label>
        <label className={styles.field}>
          <span className={styles.subtle}>路由</span>
          <select
            className={styles.select}
            aria-label="按路由筛选"
            value={routeFilter}
            onChange={(e) => onRouteFilterChange(e.target.value)}
          >
            <option value="all">全部</option>
            <option value="evidence">证据</option>
            <option value="wiki">Wiki</option>
            <option value="both">证据 + Wiki</option>
            <option value="none">无召回</option>
          </select>
        </label>
        {onKbFilterChange && kbOptions.length > 0 ? (
          <label className={styles.field}>
            <span className={styles.subtle}>知识库</span>
            <select
              className={styles.select}
              aria-label="按知识库筛选召回"
              value={kbFilter}
              onChange={(e) => onKbFilterChange(e.target.value)}
            >
              <option value="all">全部</option>
              {kbOptions.map((kb) => (
                <option key={kb.id} value={kb.id}>
                  {kb.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button type="button" className={chrome.button} onClick={onRetry} disabled={loading}>
          {loading ? "加载中…" : "刷新召回"}
        </button>
      </div>
      {err ? <ErrorBox err={err} onRetry={onRetry} /> : null}
      {loading && all.length === 0 ? <div className={styles.empty}>加载召回记录…</div> : null}
      {!loading && recall && all.length === 0 && !err ? (
        <div className={styles.empty}>暂无召回记录。</div>
      ) : null}
      {recall && all.length > 0 && items.length === 0 ? (
        <div className={styles.empty}>没有符合筛选条件的召回记录。</div>
      ) : null}
      {items.length > 0 ? (
        <>
          <div className={styles.subtle} aria-live="polite">
            显示 {items.length} / {all.length} 条召回记录
          </div>
          <ul className={styles.list}>
            {items.map((tr) => (
              <li key={tr.traceId} className={styles.item}>
                <div className={styles.itemHead}>
                  <span className={styles.mono}>{tr.traceId}</span>
                  <span className={styles.itemActions}>
                    <span className={styles.badge}>{labelOf(ROUTE_LABELS, tr.route)}</span>
                    {tr.degraded ? (
                      <span className={`${styles.badge} ${styles.badgeWarn}`}>降级</span>
                    ) : null}
                  </span>
                </div>
                <div className={styles.subtle}>
                  {tr.createdAt} · 第 {tr.turn} 轮 · 会话{" "}
                  <span title={tr.sessionHash}>{tr.sessionHash.slice(0, 8)}…</span>
                </div>
                {tr.kbScope && tr.kbScope.length > 0 ? (
                  <div className={styles.subtle}>知识库范围：{tr.kbScope.join("、")}</div>
                ) : null}
                <div className={styles.subtle}>
                  token {tr.tokens.total}（证据 {tr.tokens.evidence} / Wiki {tr.tokens.wiki}）·{" "}
                  {tr.latencyMs}ms · 丢弃 {tr.droppedIds.length}
                  {tr.droppedPlanes ? `（${tr.droppedPlanes}）` : ""}
                </div>
                <div className={styles.snippet}>原因：{tr.reason}</div>
                <details className={styles.details}>
                  <summary>查看检索详情（丢弃/适用性/上下文）</summary>
                  <div className={styles.mono}>traceId：{tr.traceId}</div>
                  <div className={styles.mono}>sessionHash：{tr.sessionHash}</div>
                  <div className={styles.subtle}>
                    token 证据 {tr.tokens.evidence} / Wiki {tr.tokens.wiki} / 合计 {tr.tokens.total}{" "}
                    · {tr.latencyMs}ms
                    {tr.droppedPlanes ? ` · 丢弃面 ${tr.droppedPlanes}` : ""}
                  </div>
                  {tr.queryContext ? (
                    <div className={styles.subtle}>
                      查询上下文：
                      {[
                        tr.queryContext.language ? `语言 ${tr.queryContext.language}` : "",
                        tr.queryContext.version ? `版本 ${tr.queryContext.version}` : "",
                        tr.queryContext.environment ? `环境 ${tr.queryContext.environment}` : "",
                      ]
                        .filter(Boolean)
                        .join(" · ") || "（空）"}
                    </div>
                  ) : null}
                  {tr.asOf ? <div className={styles.subtle}>as-of：{tr.asOf}</div> : null}
                  {tr.droppedIds.length > 0 ? (
                    <div className={styles.mono}>丢弃 ID：{tr.droppedIds.join("、")}</div>
                  ) : null}
                  {tr.ineligiblePageIds && tr.ineligiblePageIds.length > 0 ? (
                    <div className={styles.mono}>硬过滤页面：{tr.ineligiblePageIds.join("、")}</div>
                  ) : null}
                  {tr.applicabilityNotes && tr.applicabilityNotes.length > 0 ? (
                    <ul className={styles.list}>
                      {tr.applicabilityNotes.map((note) => (
                        <li key={note.pageId} className={styles.subtle}>
                          软降权 {note.pageId}：{note.reasons.join("、") || "（无原因）"}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </details>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}
