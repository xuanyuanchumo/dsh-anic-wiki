/**
 * 提案视图：只读提案元数据列表、待审快捷筛选、列表项详情展开（/proposal）与降级提示。
 * 边界：详情正文为 Host 截断投影；不提供审批/拒绝/删除按钮。
 * 质量属性：FR-28、FR-58、SEC-06、RD-04。
 */
import styles from "../workbench.module.css";
import chrome from "./chrome.module.css";
import type { ProposalDto } from "../../shared/dto";
import type { ProposalDetailDto } from "../../shared/ops-dto";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import { Pager } from "./Pager";
import { ProposalDetail } from "./ProposalDetail";
import { PROPOSAL_KIND_LABELS, PROPOSAL_STATUS_LABELS, labelOf } from "./format";

export interface ProposalsPanelProps {
  idPrefix?: string;
  proposals: ProposalDto | null;
  err: ErrorInfo | null;
  loading: boolean;
  limit: number;
  limitOptions: number[];
  onLimitChange: (limit: number) => void;
  statusFilter: string;
  onStatusFilterChange: (status: string) => void;
  kindFilter: string;
  onKindFilterChange: (kind: string) => void;
  kbFilter?: string;
  kbOptions?: ReadonlyArray<{ id: string; label: string }>;
  onKbFilterChange?: (kb: string) => void;
  onRetry: () => void;
  selectedId?: string | null;
  detail?: ProposalDetailDto | null;
  detailErr?: ErrorInfo | null;
  detailLoading?: boolean;
  onOpenDetail?: (proposalId: string) => void;
  onCloseDetail?: () => void;
  onRetryDetail?: () => void;
  /** 服务端分页翻页（v0.14.0；旧 Host 缺省 pagination 时隐藏分页）。 */
  onPageChange?: (page: number) => void;
  /** 提案详情跨视图联动（v0.14.0）：目标页/知识库/标题检索/来源原文。 */
  onOpenPage?: (kbId: string, pageId: string) => void;
  onOpenKb?: (kbId: string) => void;
  onSearchTitle?: (title: string, kbId?: string) => void;
  onOpenSource?: (kbId: string, docId: string, chunkId: number) => void;
}

export function ProposalsPanel(props: ProposalsPanelProps) {
  const {
    idPrefix = "awiki",
    proposals,
    err,
    loading,
    limit,
    limitOptions,
    onLimitChange,
    statusFilter,
    onStatusFilterChange,
    kindFilter,
    onKindFilterChange,
    kbFilter = "all",
    kbOptions = [],
    onKbFilterChange,
    onRetry,
    selectedId = null,
    detail = null,
    detailErr = null,
    detailLoading = false,
    onOpenDetail,
    onCloseDetail,
    onRetryDetail,
    onPageChange,
    onOpenPage,
    onOpenKb,
    onSearchTitle,
    onOpenSource,
  } = props;
  const all = proposals?.items ?? [];
  const pagination = proposals?.pagination;
  const pendingCount = all.filter((p) => p.status === "pending").length;
  const filtersActive = statusFilter !== "all" || kindFilter !== "all" || kbFilter !== "all";
  const items = all.filter(
    (p) =>
      (statusFilter === "all" || p.status === statusFilter) &&
      (kindFilter === "all" || p.kind === kindFilter) &&
      (kbFilter === "all" || (p.kbId ?? "general") === kbFilter),
  );
  return (
    <div
      className={styles.panel}
      id={`${idPrefix}-panel-proposals`}
      role="tabpanel"
      tabIndex={-1}
      aria-labelledby={`${idPrefix}-tab-proposals`}
      aria-busy={loading}
    >
      <div className={styles.toolbar}>
        <label className={styles.field}>
          <span className={styles.subtle}>条数</span>
          <select
            className={styles.select}
            aria-label="提案显示条数"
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
          <span className={styles.subtle}>状态</span>
          <select
            className={styles.select}
            aria-label="按状态筛选"
            value={statusFilter}
            onChange={(e) => onStatusFilterChange(e.target.value)}
          >
            <option value="all">全部</option>
            <option value="pending">待审</option>
            <option value="committed">已提交</option>
            <option value="denied">已拒绝</option>
            <option value="expired">已过期</option>
          </select>
        </label>
        <label className={styles.field}>
          <span className={styles.subtle}>类型</span>
          <select
            className={styles.select}
            aria-label="按类型筛选"
            value={kindFilter}
            onChange={(e) => onKindFilterChange(e.target.value)}
          >
            <option value="all">全部</option>
            <option value="chronicle">编年史</option>
            <option value="page">页面</option>
            <option value="repair">修复</option>
          </select>
        </label>
        {onKbFilterChange && kbOptions.length > 0 ? (
          <label className={styles.field}>
            <span className={styles.subtle}>知识库</span>
            <select
              className={styles.select}
              aria-label="按知识库筛选提案"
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
        <button
          type="button"
          className={chrome.button}
          aria-pressed={statusFilter === "pending"}
          onClick={() => onStatusFilterChange(statusFilter === "pending" ? "all" : "pending")}
        >
          {pagination
            ? statusFilter === "pending"
              ? `仅看待审（${pagination.total}）`
              : `本页待审（${pendingCount}）`
            : `仅看待审（${pendingCount}）`}
        </button>
        <button type="button" className={chrome.button} onClick={onRetry} disabled={loading}>
          {loading ? "加载中…" : "刷新提案"}
        </button>
      </div>
      <ProposalDetail
        proposalId={selectedId}
        detail={detail}
        err={detailErr}
        loading={detailLoading}
        onRetry={onRetryDetail ?? onRetry}
        onClose={onCloseDetail ?? (() => undefined)}
        kbOptions={kbOptions}
        {...(onOpenPage ? { onOpenPage } : {})}
        {...(onOpenKb ? { onOpenKb } : {})}
        {...(onSearchTitle ? { onSearchTitle } : {})}
        {...(onOpenSource ? { onOpenSource } : {})}
      />
      {err ? <ErrorBox err={err} onRetry={onRetry} /> : null}
      {proposals && proposals.degraded.length > 0 ? (
        <div className={styles.banner}>提案降级：{proposals.degraded.join("、")}</div>
      ) : null}
      {loading && all.length === 0 ? <div className={styles.empty}>加载提案…</div> : null}
      {!loading && proposals && all.length === 0 && !err ? (
        <div className={styles.empty}>
          {filtersActive ? "没有符合筛选条件的提案。" : "暂无提案。"}
        </div>
      ) : null}
      {proposals && all.length > 0 && items.length === 0 ? (
        <div className={styles.empty}>没有符合筛选条件的提案。</div>
      ) : null}
      {items.length > 0 ? (
        <>
          <div className={styles.subtle} aria-live="polite">
            显示本页 {items.length} 条提案
            {pagination
              ? ` · 共 ${pagination.total} 条（第 ${pagination.page}/${pagination.totalPages} 页）`
              : ` / 已取 ${all.length} 条`}
          </div>
          <ul className={styles.list}>
            {items.map((p) => (
              <li key={p.proposalId} className={styles.item}>
                <div className={styles.itemHead}>
                  <span className={styles.mono}>{p.proposalId}</span>
                  <span className={styles.itemActions}>
                    {p.kbId ? <span className={styles.badge}>{p.kbId}</span> : null}
                    <span className={`${styles.badge} ${styles[`status_${p.status}`] ?? ""}`}>
                      {labelOf(PROPOSAL_STATUS_LABELS, p.status)}
                    </span>
                    {onOpenDetail ? (
                      <button
                        type="button"
                        className={chrome.button}
                        aria-pressed={selectedId === p.proposalId}
                        disabled={detailLoading && selectedId === p.proposalId}
                        onClick={() => onOpenDetail(p.proposalId)}
                        aria-label={`查看提案 ${p.proposalId} 详情`}
                      >
                        详情
                      </button>
                    ) : null}
                  </span>
                </div>
                <div className={styles.subtle}>
                  {labelOf(PROPOSAL_KIND_LABELS, p.kind)} → {p.targetPageId} · 来源 {p.origin} ·{" "}
                  {p.createdAt}
                </div>
                <div className={styles.snippet}>{p.summary}</div>
                {p.sources.length > 0 ? (
                  <div className={styles.sources}>
                    <span className={styles.subtle}>引用来源：</span>
                    {p.sources.map((s) => (
                      <span key={s} className={styles.chip}>
                        {s}
                      </span>
                    ))}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <Pager
        label="提案列表分页"
        pagination={pagination}
        loading={loading}
        onChange={onPageChange}
      />
      {!loading && proposals?.truncated && !pagination ? (
        <div className={styles.subtle}>仅显示前 {proposals.items.length} 条提案。</div>
      ) : null}
    </div>
  );
}
