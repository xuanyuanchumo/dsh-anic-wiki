/**
 * 知识库页面/文档清单与独立分页控件（旧 Host 缺省 pagination 时隐藏分页并保持旧提示）。
 * 边界：仅渲染 DTO 与触发只读查看/翻页回调；不发起请求；不展示 sourcePath。
 * 质量属性：FR-39、FR-40、COMPAT-02、RD-04、MNT-01。
 */
import styles from "../workbench.module.css";
import panel from "./console-panel.module.css";
import lists from "./console-lists.module.css";
import chrome from "./chrome.module.css";
import kbPanel from "./kb-panel.module.css";
import type { KnowledgeBaseDetailDto, SlicePaginationDto } from "../../shared/dto";
import { documentSourceTypeLabel } from "../../shared/document-source";
import { Icon } from "./Icon";
import { PAGE_TYPE_LABELS } from "./kb-view-meta";
import { formatLocalTime } from "../workbench-utils";

export interface KnowledgeBaseListsProps {
  active: KnowledgeBaseDetailDto;
  selectedPageId: string | null;
  selectedDocId: string | null;
  onOpenPage?: ((pageId: string) => void) | undefined;
  onOpenDocument?: ((docId: string) => void) | undefined;
  onPageChange?: ((page: number) => void) | undefined;
  onDocPageChange?: ((page: number) => void) | undefined;
  loading: boolean;
  limit: number;
}

function Pager(props: {
  label: string;
  pagination: SlicePaginationDto | undefined;
  unit: string;
  loading: boolean;
  onChange?: ((page: number) => void) | undefined;
}) {
  const { label, pagination, unit, loading, onChange } = props;
  if (!pagination || !onChange) return null;
  return (
    <div className={kbPanel.pager} role="group" aria-label={label}>
      <button
        type="button"
        className={chrome.button}
        disabled={!pagination.hasPrev || loading}
        aria-label={`${label}上一页`}
        onClick={() => onChange(pagination.page - 1)}
      >
        <span>上一页</span>
      </button>
      <span className={kbPanel.pagerInfo}>
        第 {pagination.page} / {pagination.totalPages} 页 · 共 {pagination.total} {unit}
      </span>
      <button
        type="button"
        className={chrome.button}
        disabled={!pagination.hasNext || loading}
        aria-label={`${label}下一页`}
        onClick={() => onChange(pagination.page + 1)}
      >
        <span>下一页</span>
      </button>
    </div>
  );
}

export function KnowledgeBaseLists(props: KnowledgeBaseListsProps) {
  const {
    active,
    selectedPageId,
    selectedDocId,
    onOpenPage,
    onOpenDocument,
    onPageChange,
    onDocPageChange,
    loading,
    limit,
  } = props;
  const pagination = active.pagination;
  return (
    <>
      {active.truncated && !pagination ? (
        <div className={panel.notice} role="status">
          仅显示前 {Math.min(limit, 50)}{" "}
          条页面/文档；可调整上方条数上限或在检索/提案页查看完整结果。
        </div>
      ) : null}
      <div className={lists.twoCol}>
        <section className={lists.subSection} aria-label="页面清单">
          <div className={lists.subHead}>
            <h4 className={lists.subTitle}>页面清单</h4>
            <span className={styles.subtle}>
              显示 {active.pages.length} / {active.kb.pages}
            </span>
          </div>
          {active.pages.length === 0 ? (
            <div className={lists.emptySmall}>
              该知识库暂无 Wiki 页面。通过编译或提案审批后，页面会出现在这里。
            </div>
          ) : (
            <ul className={lists.list}>
              {active.pages.map((page) => {
                const viewing = selectedPageId === page.pageId;
                return (
                  <li
                    key={page.pageId}
                    className={
                      viewing ? `${lists.listItem} ${kbPanel.pageItemActive}` : lists.listItem
                    }
                  >
                    <div className={lists.listItemHead}>
                      <span className={lists.listTitle}>{page.title}</span>
                      <span className={panel.badgeMuted}>
                        {PAGE_TYPE_LABELS[page.type] ?? "其他"}
                      </span>
                    </div>
                    {page.summary ? <p className={lists.listDesc}>{page.summary}</p> : null}
                    <div className={lists.listMeta}>
                      <span className={panel.codeChip}>{page.pageId}</span>
                      <span>{page.sources} 来源</span>
                      {page.updated ? <span>更新于 {formatLocalTime(page.updated)}</span> : null}
                    </div>
                    {onOpenPage ? (
                      <div className={kbPanel.pageActions}>
                        <button
                          type="button"
                          className={chrome.button}
                          aria-pressed={viewing}
                          aria-label={`查看页面 ${page.title}`}
                          onClick={() => onOpenPage(page.pageId)}
                        >
                          <Icon name="search" size={13} />
                          <span>{viewing ? "正在查看" : "查看页面"}</span>
                        </button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          <Pager
            label="页面清单分页"
            pagination={pagination?.pages}
            unit="页"
            loading={loading}
            onChange={onPageChange}
          />
        </section>

        <section className={lists.subSection} aria-label="文档清单">
          <div className={lists.subHead}>
            <h4 className={lists.subTitle}>文档清单</h4>
            <span className={styles.subtle}>
              显示 {active.documents.length} / {active.kb.documents}
            </span>
          </div>
          {active.documents.length === 0 ? (
            <div className={lists.emptySmall}>
              该知识库暂无证据文档。可通过 awiki_import 或宿主导入流程补充资料。
            </div>
          ) : (
            <ul className={lists.list}>
              {active.documents.map((doc) => {
                const viewing = selectedDocId === doc.docId;
                return (
                  <li
                    key={doc.docId}
                    className={
                      viewing ? `${lists.listItem} ${kbPanel.pageItemActive}` : lists.listItem
                    }
                  >
                    <div className={lists.listItemHead}>
                      <span className={lists.listTitle}>{doc.sourceName}</span>
                      <span className={panel.badgeMuted}>
                        {documentSourceTypeLabel(doc.sourceType)} · {doc.chunkCount} 片段
                      </span>
                    </div>
                    <div className={lists.listMeta}>
                      <span className={panel.codeChip}>{doc.docId}</span>
                      {doc.importedAt ? (
                        <span>导入于 {formatLocalTime(doc.importedAt)}</span>
                      ) : null}
                    </div>
                    {onOpenDocument ? (
                      <div className={kbPanel.pageActions}>
                        <button
                          type="button"
                          className={chrome.button}
                          aria-pressed={viewing}
                          aria-label={`查看文档 ${doc.sourceName}`}
                          onClick={() => onOpenDocument(doc.docId)}
                        >
                          <Icon name="search" size={13} />
                          <span>{viewing ? "正在查看" : "查看文档"}</span>
                        </button>
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
          <Pager
            label="文档清单分页"
            pagination={pagination?.documents}
            unit="篇"
            loading={loading}
            onChange={onDocPageChange}
          />
        </section>
      </div>
    </>
  );
}
