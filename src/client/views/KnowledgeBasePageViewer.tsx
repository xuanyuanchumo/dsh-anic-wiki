/**
 * 知识库只读页面查看器：展示单页正文、标签/别名/来源与降级/截断提示。
 * 边界：仅渲染只读 DTO；不提供内容写入、审批或删除按钮；不发起请求。
 * 质量属性：FR-29、SEC-06、RD-04、MNT-01。
 */
import styles from "../workbench.module.css";
import panel from "./console-panel.module.css";
import chrome from "./chrome.module.css";
import kbPanel from "./kb-panel.module.css";
import type { KnowledgeBasePageDetailDto } from "../../shared/dto";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import { formatLocalTime } from "../workbench-utils";
import { PAGE_TYPE_LABELS } from "./kb-view-meta";

export interface KnowledgeBasePageViewerProps {
  selectedPageId: string;
  detail: KnowledgeBasePageDetailDto | null;
  loading: boolean;
  err: ErrorInfo | null;
  onClose?: () => void;
  onRetry?: () => void;
}

export function KnowledgeBasePageViewer(props: KnowledgeBasePageViewerProps) {
  const { selectedPageId, detail, loading, err, onClose, onRetry } = props;
  const appliesChips: string[] = [];
  if (detail?.appliesTo) {
    if (detail.appliesTo.language) appliesChips.push(`语言 ${detail.appliesTo.language}`);
    if (detail.appliesTo.versionRange) appliesChips.push(`版本 ${detail.appliesTo.versionRange}`);
    if (detail.appliesTo.environment) appliesChips.push(`环境 ${detail.appliesTo.environment}`);
  }
  const lifecycleChips: string[] = [];
  if (detail?.validFrom) lifecycleChips.push(`生效 ${detail.validFrom}`);
  if (detail?.validUntil) lifecycleChips.push(`失效 ${detail.validUntil}`);
  if (detail?.supersededBy) lifecycleChips.push(`已被 ${detail.supersededBy} 取代`);
  return (
    <section className={kbPanel.pageDetail} aria-label="页面内容">
      <div className={kbPanel.pageDetailHead}>
        <div className={kbPanel.pageDetailTitleBlock}>
          <h4 className={panel.subTitle}>页面内容（只读）</h4>
          {detail ? (
            <div className={kbPanel.pageDetailMeta}>
              <span className={panel.listTitle}>{detail.title}</span>
              <span className={panel.badgeMuted}>{PAGE_TYPE_LABELS[detail.type] ?? "其他"}</span>
              <span className={panel.codeChip}>{detail.pageId}</span>
              {detail.updated ? (
                <span className={styles.subtle}>更新于 {formatLocalTime(detail.updated)}</span>
              ) : null}
            </div>
          ) : (
            <div className={kbPanel.pageDetailMeta}>
              <span className={panel.codeChip}>{selectedPageId}</span>
            </div>
          )}
        </div>
        {onClose ? (
          <button type="button" className={chrome.button} onClick={onClose}>
            <span>关闭页面</span>
          </button>
        ) : null}
      </div>

      {loading && !detail ? <div className={styles.empty}>加载页面内容中…</div> : null}

      {err ? (
        <div className={panel.errorWrap}>
          <ErrorBox err={err} {...(onRetry ? { onRetry } : {})} />
          {detail ? (
            <div className={styles.subtle}>以下为上次成功获取的页面内容，可能已过期。</div>
          ) : null}
        </div>
      ) : null}

      {detail ? (
        <>
          {detail.summary ? <p className={panel.detailDesc}>{detail.summary}</p> : null}
          {detail.tags.length > 0 || detail.aliases.length > 0 || detail.sources.length > 0 ? (
            <div className={kbPanel.pageMetaGroups}>
              {detail.tags.length > 0 ? (
                <div className={kbPanel.pageMetaRow}>
                  <span className={kbPanel.pageMetaLabel}>标签</span>
                  <span className={panel.badgeRow}>
                    {detail.tags.map((tag) => (
                      <span key={`tag-${tag}`} className={panel.badge}>
                        {tag}
                      </span>
                    ))}
                  </span>
                </div>
              ) : null}
              {detail.aliases.length > 0 ? (
                <div className={kbPanel.pageMetaRow}>
                  <span className={kbPanel.pageMetaLabel}>别名</span>
                  <span className={panel.badgeRow}>
                    {detail.aliases.map((alias) => (
                      <span key={`alias-${alias}`} className={panel.badgeMuted}>
                        {alias}
                      </span>
                    ))}
                  </span>
                </div>
              ) : null}
              {detail.sources.length > 0 ? (
                <div className={kbPanel.pageMetaRow}>
                  <span className={kbPanel.pageMetaLabel}>来源</span>
                  <span className={panel.badgeRow}>
                    {detail.sources.map((source) => (
                      <span key={`source-${source}`} className={panel.codeChip}>
                        {source}
                      </span>
                    ))}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}
          {appliesChips.length > 0 || lifecycleChips.length > 0 ? (
            <div className={kbPanel.pageMetaGroups}>
              {appliesChips.length > 0 ? (
                <div className={kbPanel.pageMetaRow}>
                  <span className={kbPanel.pageMetaLabel}>适用范围</span>
                  <span className={panel.badgeRow}>
                    {appliesChips.map((chip) => (
                      <span key={`applies-${chip}`} className={panel.badge}>
                        {chip}
                      </span>
                    ))}
                  </span>
                </div>
              ) : null}
              {lifecycleChips.length > 0 ? (
                <div className={kbPanel.pageMetaRow}>
                  <span className={kbPanel.pageMetaLabel}>生命周期</span>
                  <span className={panel.badgeRow}>
                    {lifecycleChips.map((chip) => (
                      <span key={`lifecycle-${chip}`} className={panel.badgeMuted}>
                        {chip}
                      </span>
                    ))}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}
          {detail.degraded.length > 0 ? (
            <div className={panel.notice} role="status">
              当前处于降级状态：{detail.degraded.join("、")}
            </div>
          ) : null}
          {detail.bodyTruncated ? (
            <div className={panel.notice} role="status">
              页面正文较长，仅显示前 20000 字符。
            </div>
          ) : null}
          <pre className={kbPanel.pageBody}>{detail.body || "（空页面）"}</pre>
        </>
      ) : !loading && !err ? (
        <div className={styles.empty}>选择页面查看只读正文与来源。</div>
      ) : null}
    </section>
  );
}
