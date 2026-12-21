/**
 * 知识库学习/审阅文档阅读器：按片段分页展示只读正文、来源元数据、上下部分与相邻文档导航与学习辅助。
 * 边界：仅渲染白名单 DTO；不展示 sourcePath/哈希；不提供内容写入、审批或删除按钮。
 * 质量属性：FR-40、FR-41、FR-39、SEC-03、SEC-06、MNT-01。
 */
import styles from "../workbench.module.css";
import panel from "./console-panel.module.css";
import chrome from "./chrome.module.css";
import kbPanel from "./kb-panel.module.css";
import kbReader from "./kb-reader.module.css";
import type {
  KnowledgeBaseDocumentDetailDto,
  KnowledgeBaseStudyRequestDto,
  KnowledgeBaseStudyResultDto,
} from "../../shared/dto";
import { documentSourceTypeLabel } from "../../shared/document-source";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import { formatLocalTime } from "../workbench-utils";
import { MarkdownLite } from "./MarkdownLite";
import { StudyAssistant } from "./StudyAssistant";

export interface DocNavItem {
  docId: string;
  sourceName: string;
}

export interface KnowledgeBaseDocumentViewerProps {
  selectedDocId: string;
  detail: KnowledgeBaseDocumentDetailDto | null;
  loading: boolean;
  err: ErrorInfo | null;
  kbId?: string;
  prevDoc?: DocNavItem | null;
  nextDoc?: DocNavItem | null;
  onOpenDocument?: (docId: string) => void;
  onClose?: () => void;
  onRetry?: () => void;
  onChunkPageChange?: (page: number) => void;
  studyResult?: KnowledgeBaseStudyResultDto | null;
  studyErr?: ErrorInfo | null;
  studyLoading?: boolean;
  onStudy?: (input: KnowledgeBaseStudyRequestDto) => void | Promise<void>;
}

export function KnowledgeBaseDocumentViewer(props: KnowledgeBaseDocumentViewerProps) {
  const {
    selectedDocId,
    detail,
    loading,
    err,
    kbId,
    prevDoc = null,
    nextDoc = null,
    onOpenDocument,
    onClose,
    onRetry,
    onChunkPageChange,
    studyResult = null,
    studyErr = null,
    studyLoading = false,
    onStudy,
  } = props;
  const pagination = detail?.pagination;
  const chunks = detail?.chunks ?? [];

  return (
    <section className={kbPanel.pageDetail} aria-label="文档内容">
      <div className={kbPanel.pageDetailHead}>
        <div className={kbPanel.pageDetailTitleBlock}>
          <span className={kbPanel.readerEyebrow}>学习与审阅 · 文档</span>
          <h4 className={panel.subTitle}>文档内容（只读）</h4>
          {detail ? (
            <div className={kbPanel.pageDetailMeta}>
              <span className={panel.listTitle}>{detail.title}</span>
              <span className={panel.badgeMuted}>{documentSourceTypeLabel(detail.sourceType)}</span>
              <span className={panel.codeChip}>{detail.docId}</span>
              {detail.importedAt ? (
                <span className={styles.subtle}>导入于 {formatLocalTime(detail.importedAt)}</span>
              ) : null}
            </div>
          ) : (
            <div className={kbPanel.pageDetailMeta}>
              <span className={panel.codeChip}>{selectedDocId}</span>
            </div>
          )}
        </div>
        <div className={kbPanel.readerHeadActions}>
          {detail && onOpenDocument ? (
            <>
              <button
                type="button"
                className={chrome.button}
                disabled={!prevDoc}
                aria-label={
                  prevDoc ? `上一篇文档：${prevDoc.sourceName}` : "已是本页清单第一篇文档"
                }
                onClick={() => prevDoc && onOpenDocument(prevDoc.docId)}
              >
                <span>上一篇</span>
              </button>
              <button
                type="button"
                className={chrome.button}
                disabled={!nextDoc}
                aria-label={
                  nextDoc ? `下一篇文档：${nextDoc.sourceName}` : "已是本页清单最后一篇文档"
                }
                onClick={() => nextDoc && onOpenDocument(nextDoc.docId)}
              >
                <span>下一篇</span>
              </button>
            </>
          ) : null}
          {onClose ? (
            <button type="button" className={chrome.button} onClick={onClose}>
              <span>关闭文档</span>
            </button>
          ) : null}
        </div>
      </div>

      {loading && !detail ? <div className={styles.empty}>加载文档内容中…</div> : null}

      {err ? (
        <div className={panel.errorWrap}>
          <ErrorBox err={err} {...(onRetry ? { onRetry } : {})} />
          {detail ? (
            <div className={styles.subtle}>以下为上次成功获取的文档内容，可能已过期。</div>
          ) : null}
        </div>
      ) : null}

      {detail ? (
        <>
          <p className={panel.detailDesc}>来源：{detail.sourceLabel}</p>
          <div className={kbPanel.readingStats} aria-label="阅读信息">
            <span>{detail.chunkCount} 个片段</span>
            <span>{detail.totalChars} 字符</span>
            {pagination ? (
              <span>
                第 {pagination.page} / {pagination.totalPages} 部分
              </span>
            ) : null}
          </div>
          {detail.degraded.length > 0 ? (
            <div className={panel.notice} role="status">
              当前处于降级状态：{detail.degraded.join("、")}
            </div>
          ) : null}
          {chunks.length === 0 ? (
            <div className={styles.empty}>该文档暂无可展示的正文片段。</div>
          ) : (
            <div className={kbReader.docChunks}>
              {chunks.map((chunk) => (
                <article
                  key={`${detail.docId}-${chunk.chunkId}`}
                  className={kbReader.docChunk}
                  aria-label={`文档片段 ${chunk.ordinal + 1}`}
                >
                  <div className={kbReader.docChunkHead}>
                    <span className={panel.badge}>
                      片段 {chunk.ordinal + 1}
                      {detail.chunkCount > 0 ? ` / ${detail.chunkCount}` : ""}
                    </span>
                    {chunk.headingPath ? (
                      <span className={kbReader.docChunkHeading}>{chunk.headingPath}</span>
                    ) : null}
                  </div>
                  <MarkdownLite text={chunk.content} idPrefix={`kb-doc-${chunk.chunkId}`} />
                </article>
              ))}
            </div>
          )}
          {pagination && onChunkPageChange ? (
            <div className={kbPanel.pager} role="group" aria-label="文档分页">
              <button
                type="button"
                className={chrome.button}
                disabled={!pagination.hasPrev || loading}
                aria-label="上一部分文档"
                onClick={() => onChunkPageChange(pagination.page - 1)}
              >
                <span>上一部分</span>
              </button>
              <span className={kbPanel.pagerInfo}>
                第 {pagination.page} / {pagination.totalPages} 部分 · 每部分 {pagination.pageSize}{" "}
                片段
              </span>
              <button
                type="button"
                className={chrome.button}
                disabled={!pagination.hasNext || loading}
                aria-label="下一部分文档"
                onClick={() => onChunkPageChange(pagination.page + 1)}
              >
                <span>下一部分</span>
              </button>
            </div>
          ) : null}
          {kbId && onStudy ? (
            <StudyAssistant
              key={`doc-${kbId}-${detail.docId}`}
              targetType="document"
              kbId={kbId}
              targetId={detail.docId}
              result={studyResult}
              err={studyErr}
              loading={studyLoading}
              onStudy={onStudy}
            />
          ) : null}
        </>
      ) : !loading && !err ? (
        <div className={styles.empty}>选择文档查看只读正文与来源。</div>
      ) : null}
    </section>
  );
}
