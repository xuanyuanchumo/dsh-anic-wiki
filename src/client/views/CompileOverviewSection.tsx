/**
 * 编译概览区块（v0.14.0 从 CompilePanel 拆分）：来源文档分页列表 + 知识库/提案联动入口。
 * 边界：只渲染概览数据与回调；不发起请求、不持有表单状态。
 */
import styles from "../workbench.module.css";
import chrome from "./chrome.module.css";
import ops from "./ops.module.css";
import type { CompileOverviewDto } from "../../shared/ops-dto";
import { Pager } from "./Pager";

export interface CompileOverviewSectionProps {
  overview: CompileOverviewDto;
  loading: boolean;
  onPickDoc: (docId: string) => void;
  onPageChange?: (page: number) => void;
  onOpenDocument?: (kbId: string, docId: string) => void;
  onOpenKb?: (kbId: string) => void;
  onOpenProposals?: (kbId: string) => void;
}

export function CompileOverviewSection(props: CompileOverviewSectionProps) {
  const { overview, loading, onPickDoc, onPageChange, onOpenDocument, onOpenKb, onOpenProposals } =
    props;
  return (
    <section className={ops.section} aria-label="编译概览">
      <div className={ops.sectionHead}>
        <h3 className={ops.sectionTitle}>编译概览 · {overview.kbId}</h3>
        <span className={ops.actions}>
          <span className={styles.badge}>
            LLM 增强：{overview.llmEnabled ? "已启用" : "未启用"}
          </span>
          <span
            className={`${styles.badge}${overview.errorBookOpen > 0 ? ` ${styles.badgeWarn}` : ""}`}
          >
            错题本待处理 {overview.errorBookOpen}
          </span>
          {onOpenKb ? (
            <button
              type="button"
              className={chrome.smallButton}
              onClick={() => onOpenKb(overview.kbId)}
            >
              打开知识库
            </button>
          ) : null}
          {onOpenProposals ? (
            <button
              type="button"
              className={chrome.smallButton}
              onClick={() => onOpenProposals(overview.kbId)}
            >
              全部提案
            </button>
          ) : null}
        </span>
      </div>
      <div className={ops.meta}>
        来源文档 {overview.pagination?.total ?? overview.documents.length} 篇
        {overview.pagination
          ? `（第 ${overview.pagination.page}/${overview.pagination.totalPages} 页）`
          : overview.truncated
            ? "（已截断展示）"
            : ""}
        。预览不会调用 LLM、不写错题本、不保存提案；正式编译写入请通过 awiki_compile
        工具并走宿主审批。
      </div>
      {overview.documents.length > 0 ? (
        <ul className={styles.list}>
          {overview.documents.map((doc) => (
            <li key={doc.docId} className={ops.row}>
              <div className={ops.rowHead}>
                <span>{doc.title}</span>
                <span className={ops.actions}>
                  <span className={styles.badge}>{doc.sourceType}</span>
                  <span className={styles.badge}>{doc.chunkCount} 片段</span>
                  <button
                    type="button"
                    className={chrome.button}
                    onClick={() => onPickDoc(doc.docId)}
                  >
                    选为来源
                  </button>
                  {onOpenDocument ? (
                    <button
                      type="button"
                      className={chrome.smallButton}
                      aria-label={`打开来源文档 ${doc.title}`}
                      onClick={() => onOpenDocument(overview.kbId, doc.docId)}
                    >
                      打开文档
                    </button>
                  ) : null}
                </span>
              </div>
              <div className={ops.meta}>文档 ID：{doc.docId}</div>
            </li>
          ))}
        </ul>
      ) : (
        <div className={styles.empty}>当前知识库暂无来源文档，可使用仅摘要预览。</div>
      )}
      <Pager
        label="编译来源文档分页"
        pagination={overview.pagination}
        unit="篇"
        loading={loading}
        {...(onPageChange ? { onChange: onPageChange } : {})}
      />
    </section>
  );
}
