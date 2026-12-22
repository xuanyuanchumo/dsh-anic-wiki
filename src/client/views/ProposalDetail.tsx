/**
 * 提案详情卡片：只读展示提案元数据、patch 预览（截断标记）、引用来源与过期信息。
 * 边界：不提供审批/拒绝/删除；正文截断到 Host 投影上限并显式标注；不展示本地路径。
 * 质量属性：FR-58、SEC-06、RD-04。
 */
import chrome from "./chrome.module.css";
import styles from "../workbench.module.css";
import ops from "./ops.module.css";
import type { ProposalDetailDto } from "../../shared/ops-dto";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import { PROPOSAL_KIND_LABELS, PROPOSAL_STATUS_LABELS, labelOf } from "./format";

export interface ProposalDetailProps {
  proposalId: string | null;
  detail: ProposalDetailDto | null;
  err: ErrorInfo | null;
  loading: boolean;
  onRetry: () => void;
  onClose: () => void;
}

export function ProposalDetail(props: ProposalDetailProps) {
  const { proposalId, detail, err, loading, onRetry, onClose } = props;
  if (!proposalId) return null;
  return (
    <section className={ops.section} aria-label="提案详情" data-proposal-detail={proposalId}>
      <div className={ops.sectionHead}>
        <h3 className={ops.sectionTitle}>提案详情</h3>
        <button type="button" className={chrome.button} onClick={onClose}>
          关闭详情
        </button>
      </div>
      {err ? <ErrorBox err={err} onRetry={onRetry} /> : null}
      {loading && !detail ? <div className={styles.empty}>加载提案详情…</div> : null}
      {!loading && !detail && !err ? <div className={styles.empty}>暂无提案详情。</div> : null}
      {detail ? (
        <>
          <div className={ops.rowHead}>
            <span className={styles.mono}>{detail.proposalId}</span>
            <span className={ops.actions}>
              {detail.kbId ? <span className={styles.badge}>{detail.kbId}</span> : null}
              <span className={`${styles.badge} ${styles[`status_${detail.status}`] ?? ""}`}>
                {labelOf(PROPOSAL_STATUS_LABELS, detail.status)}
              </span>
              <span className={styles.badge}>{labelOf(PROPOSAL_KIND_LABELS, detail.kind)}</span>
            </span>
          </div>
          <div className={ops.meta}>
            目标页 {detail.targetPageId} · 目标页{detail.targetPageExists ? "已存在" : "不存在"} ·
            patch 操作 {detail.patch.operation}
          </div>
          <div className={ops.meta}>
            创建 {detail.createdAt} · 过期 {detail.expiresAt} ·{" "}
            {detail.expired ? "已过期" : `剩余 ${detail.daysRemaining} 天`}
            {detail.baseSha256 ? ` · 基线 ${detail.baseSha256.slice(0, 12)}…` : ""}
          </div>
          <div className={styles.snippet}>{detail.summary}</div>
          <div className={ops.meta}>
            页面标题：{detail.patch.title} · 类型：{detail.patch.type}
            {detail.patch.kbId ? ` · 知识库 ${detail.patch.kbId}` : ""}
          </div>
          {detail.patch.validFrom || detail.patch.validUntil || detail.patch.supersededBy ? (
            <div className={ops.meta}>
              {detail.patch.validFrom ? `生效 ${detail.patch.validFrom} ` : ""}
              {detail.patch.validUntil ? `失效 ${detail.patch.validUntil} ` : ""}
              {detail.patch.supersededBy ? `被替代 ${detail.patch.supersededBy}` : ""}
            </div>
          ) : null}
          {detail.patch.summary ? (
            <div className={ops.meta}>patch 摘要：{detail.patch.summary}</div>
          ) : null}
          {detail.patch.bodyPreview ? (
            <>
              <pre className={ops.pre} aria-label="提案正文预览">
                {detail.patch.bodyPreview}
              </pre>
              {detail.patch.bodyTruncated ? (
                <div className={ops.meta}>正文已截断展示，完整内容以宿主审批时读取为准。</div>
              ) : null}
            </>
          ) : null}
          {detail.patch.tags.length > 0 ? (
            <div className={styles.sources}>
              <span className={styles.subtle}>标签：</span>
              {detail.patch.tags.map((t) => (
                <span key={t} className={styles.chip}>
                  {t}
                </span>
              ))}
            </div>
          ) : null}
          {detail.patch.aliases.length > 0 ? (
            <div className={styles.sources}>
              <span className={styles.subtle}>别名：</span>
              {detail.patch.aliases.map((a) => (
                <span key={a} className={styles.chip}>
                  {a}
                </span>
              ))}
            </div>
          ) : null}
          {detail.sources.length > 0 ? (
            <div className={styles.sources}>
              <span className={styles.subtle}>引用来源：</span>
              {detail.sources.map((s) => (
                <span key={s} className={styles.chip}>
                  {s}
                </span>
              ))}
            </div>
          ) : null}
          {detail.degraded.length > 0 ? (
            <div className={styles.banner}>详情降级：{detail.degraded.join("、")}</div>
          ) : null}
          <div className={ops.note}>
            只读详情：审批、拒绝或删除仍通过宿主审批通道与 awiki_proposal 工具完成。
          </div>
        </>
      ) : null}
    </section>
  );
}
