/**
 * 知识库学习/审阅页面阅读器：安全 Markdown、目录大纲、阅读统计、上下页导航与宿主模型学习辅助。
 * 边界：仅渲染只读 DTO；不提供内容写入、审批或删除按钮；模型调用仅在显式点击后由上层触发。
 * 质量属性：FR-29、FR-39、FR-41、FR-86、FR-88、SEC-06、RD-04、MNT-01。
 */
import styles from "../workbench.module.css";
import panel from "./console-panel.module.css";
import lists from "./console-lists.module.css";
import chrome from "./chrome.module.css";
import kbPanel from "./kb-panel.module.css";
import kbReader from "./kb-reader.module.css";
import type {
  KnowledgeBasePageDetailDto,
  KnowledgeBaseStudyRequestDto,
  KnowledgeBaseStudyResultDto,
} from "../../shared/dto";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import { formatLocalTime } from "../workbench-utils";
import { PageCopyRefButton } from "./PageCopyRefButton";
import { PageQualityCard } from "./PageQualityCard";
import { PAGE_TYPE_LABELS } from "./kb-view-meta";
import { MarkdownLite, extractOutline, type CitationClickHandler } from "./MarkdownLite";
import { StudyAssistant } from "./StudyAssistant";

const SOURCE_ANCHOR_RE = /^([a-f0-9]{16})#(\d{1,9})(?:@[a-f0-9]{16})?$/;

/** 解析 frontmatter 来源引用（docId#chunkId[@contentHash16]）为可定位锚点；非法格式返回 null。 */
function parseSourceAnchor(source: string): { docId: string; chunkId: number } | null {
  const match = SOURCE_ANCHOR_RE.exec(source.trim());
  if (!match?.[1] || match[2] === undefined) return null;
  return { docId: match[1], chunkId: Number(match[2]) };
}

export interface PageNavItem {
  pageId: string;
  title: string;
}

export interface KnowledgeBasePageViewerProps {
  selectedPageId: string;
  detail: KnowledgeBasePageDetailDto | null;
  loading: boolean;
  err: ErrorInfo | null;
  kbId?: string;
  prevPage?: PageNavItem | null;
  nextPage?: PageNavItem | null;
  onOpenPage?: (pageId: string) => void;
  onClose?: () => void;
  onRetry?: () => void;
  studyResult?: KnowledgeBaseStudyResultDto | null;
  studyErr?: ErrorInfo | null;
  studyLoading?: boolean;
  onStudy?: (input: KnowledgeBaseStudyRequestDto) => void | Promise<void>;
  /** 点击来源引用/正文引用锚点/学习辅助引用依据时定位原文片段（同库）。 */
  onOpenCitation?: CitationClickHandler;
}

export function KnowledgeBasePageViewer(props: KnowledgeBasePageViewerProps) {
  const {
    selectedPageId,
    detail,
    loading,
    err,
    kbId,
    prevPage = null,
    nextPage = null,
    onOpenPage,
    onClose,
    onRetry,
    studyResult = null,
    studyErr = null,
    studyLoading = false,
    onStudy,
    onOpenCitation,
  } = props;
  const appliesChips: string[] = [];
  if (detail?.appliesTo) {
    if (detail.appliesTo.language) appliesChips.push(`语言 ${detail.appliesTo.language}`);
    if (detail.appliesTo.versionRange) appliesChips.push(`版本 ${detail.appliesTo.versionRange}`);
    if (detail.appliesTo.environment) appliesChips.push(`环境 ${detail.appliesTo.environment}`);
  }
  const lifecycleChips: string[] = [];
  if (detail?.archived) lifecycleChips.push("已归档");
  if (detail?.validFrom) lifecycleChips.push(`生效 ${detail.validFrom}`);
  if (detail?.validUntil) lifecycleChips.push(`失效 ${detail.validUntil}`);
  if (detail?.supersededBy) lifecycleChips.push(`已被 ${detail.supersededBy} 取代`);
  const body = detail?.body ?? "";
  const outline = detail ? extractOutline(body, "kb-md") : [];
  const charCount = Array.from(body).length;
  const readingMinutes = charCount > 0 ? Math.max(1, Math.ceil(charCount / 400)) : 0;

  return (
    <section className={kbPanel.pageDetail} aria-label="页面内容" aria-busy={loading}>
      <div className={kbPanel.pageDetailHead}>
        <div className={kbPanel.pageDetailTitleBlock}>
          <span className={kbPanel.readerEyebrow}>学习与审阅 · 页面</span>
          <h4 className={lists.subTitle}>页面内容（只读）</h4>
          {detail ? (
            <div className={kbPanel.pageDetailMeta}>
              <span className={lists.listTitle}>{detail.title}</span>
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
        <div className={kbPanel.readerHeadActions}>
          {detail ? <PageCopyRefButton pageId={detail.pageId} /> : null}
          {detail && onOpenPage ? (
            <>
              <button
                type="button"
                className={chrome.button}
                disabled={!prevPage}
                aria-label={prevPage ? `上一页：${prevPage.title}` : "已是本页清单第一页"}
                onClick={() => prevPage && onOpenPage(prevPage.pageId)}
              >
                <span>上一页</span>
              </button>
              <button
                type="button"
                className={chrome.button}
                disabled={!nextPage}
                aria-label={nextPage ? `下一页：${nextPage.title}` : "已是本页清单最后一页"}
                onClick={() => nextPage && onOpenPage(nextPage.pageId)}
              >
                <span>下一页</span>
              </button>
            </>
          ) : null}
          {onClose ? (
            <button type="button" className={chrome.button} onClick={onClose}>
              <span>关闭页面</span>
            </button>
          ) : null}
        </div>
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
          {detail.archived ? (
            <div className={panel.notice} role="status">
              本页已归档：不参与检索、召回与质量统计；可经
              awiki_lifecycle（action=restore）工具恢复。
            </div>
          ) : null}
          {detail.summary ? <p className={panel.detailDesc}>{detail.summary}</p> : null}
          <div className={kbPanel.readingStats} aria-label="阅读信息">
            <span>{charCount} 字符</span>
            <span>预计阅读 {readingMinutes} 分钟</span>
            <span>{outline.length} 个标题</span>
            <span>{detail.sources.length} 个来源</span>
          </div>
          {detail.quality ? <PageQualityCard quality={detail.quality} /> : null}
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
                    {detail.sources.map((source) => {
                      const anchor = onOpenCitation ? parseSourceAnchor(source) : null;
                      return anchor ? (
                        <button
                          key={`source-${source}`}
                          type="button"
                          className={kbReader.sourceCite}
                          title={`定位来源片段 ${anchor.docId}#${anchor.chunkId}`}
                          aria-label={`定位来源片段 ${source}`}
                          onClick={() => onOpenCitation?.(anchor.docId, anchor.chunkId)}
                        >
                          {source}
                        </button>
                      ) : (
                        <span key={`source-${source}`} className={panel.codeChip}>
                          {source}
                        </span>
                      );
                    })}
                  </span>
                </div>
              ) : null}
            </div>
          ) : null}
          {detail.backlinks !== undefined ? (
            <div className={kbPanel.pageMetaGroups} aria-label="反向链接">
              <div className={kbPanel.pageMetaRow}>
                <span className={kbPanel.pageMetaLabel}>反向链接</span>
                {detail.backlinks.length === 0 ? (
                  <span className={styles.subtle}>暂无同库页面引用本页。</span>
                ) : onOpenPage ? (
                  <span className={panel.badgeRow}>
                    {detail.backlinks.map((item) => (
                      <button
                        key={`backlink-${item.pageId}`}
                        type="button"
                        className={kbReader.sourceCite}
                        title={`打开引用页面 ${item.title}`}
                        aria-label={`反向链接：${item.title}`}
                        onClick={() => onOpenPage(item.pageId)}
                      >
                        {item.title}
                      </button>
                    ))}
                  </span>
                ) : (
                  <span className={panel.badgeRow}>
                    {detail.backlinks.map((item) => (
                      <span key={`backlink-${item.pageId}`} className={panel.badgeMuted}>
                        {item.title}
                      </span>
                    ))}
                  </span>
                )}
              </div>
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
          <div className={outline.length > 0 ? kbPanel.readerLayout : undefined}>
            {outline.length > 0 ? (
              <nav className={kbPanel.outline} aria-label="页面目录">
                <span className={kbPanel.outlineTitle}>本页目录</span>
                <ol className={kbPanel.outlineList}>
                  {outline.map((item) => (
                    <li key={item.id} data-level={item.level}>
                      <a href={`#${item.id}`}>{item.text}</a>
                    </li>
                  ))}
                </ol>
              </nav>
            ) : null}
            <article className={kbPanel.readerBody} aria-label="页面正文">
              {body ? (
                <MarkdownLite
                  text={body}
                  idPrefix="kb-md"
                  {...(onOpenCitation ? { onCitationClick: onOpenCitation } : {})}
                  {...(onOpenPage ? { onWikiLinkClick: onOpenPage } : {})}
                />
              ) : (
                <div className={styles.empty}>（空页面）</div>
              )}
            </article>
          </div>
          {kbId && onStudy ? (
            <StudyAssistant
              key={`page-${kbId}-${detail.pageId}`}
              targetType="page"
              kbId={kbId}
              targetId={detail.pageId}
              result={studyResult}
              err={studyErr}
              loading={studyLoading}
              onStudy={onStudy}
              {...(onOpenCitation ? { onOpenCitation } : {})}
            />
          ) : null}
        </>
      ) : !loading && !err ? (
        <div className={styles.empty}>选择页面查看只读正文与来源。</div>
      ) : null}
    </section>
  );
}
