/**
 * 只读编译预览结果视图：草稿元信息、校验错误、正文预览与降级提示（纯展示）。
 * 边界：不发起请求、不修改表单状态；只渲染已通过守卫的 CompilePreviewDto。
 * 质量属性：FR-58、SEC-06、COMPAT-02、MNT-01。
 */
import styles from "../workbench.module.css";
import ops from "./ops.module.css";
import type { CompilePreviewDto } from "../../shared/ops-dto";

export function CompilePreviewResultView({ preview }: { preview: CompilePreviewDto }) {
  return (
    <section className={ops.section} aria-label="编译预览结果" data-compile-preview="1">
      <div className={ops.sectionHead}>
        <h3 className={ops.sectionTitle}>预览结果</h3>
        <span
          className={`${styles.badge}${preview.ok ? ` ${styles.status_committed}` : ` ${styles.status_denied}`}`}
        >
          {preview.ok ? "草稿校验通过" : "草稿校验未通过"}
        </span>
      </div>
      {preview.degraded.length > 0 ? (
        <div className={styles.banner}>预览降级：{preview.degraded.join("、")}</div>
      ) : null}
      {preview.errors.length > 0 ? (
        <ul className={styles.list}>
          {preview.errors.map((issue, idx) => (
            <li key={`${issue.errorType}-${idx}`} className={ops.meta} role="alert">
              {issue.errorType} · {issue.pageId || "(未知页面)"} · {issue.detail}
            </li>
          ))}
        </ul>
      ) : null}
      {preview.draft ? (
        <>
          <div className={ops.meta}>
            页面：{preview.draft.pageId} · 标题：{preview.draft.title} · 类型：
            {preview.draft.type}
          </div>
          {preview.draft.summary ? (
            <div className={styles.snippet}>{preview.draft.summary}</div>
          ) : null}
          {preview.draft.bodyPreview ? (
            <pre className={ops.pre} aria-label="编译正文预览">
              {preview.draft.bodyPreview}
            </pre>
          ) : null}
          {preview.draft.bodyTruncated ? <div className={ops.meta}>正文已截断展示。</div> : null}
          {preview.draft.tags.length > 0 || preview.draft.aliases.length > 0 ? (
            <div className={styles.sources}>
              {preview.draft.tags.map((t) => (
                <span key={`t-${t}`} className={styles.chip}>
                  #{t}
                </span>
              ))}
              {preview.draft.aliases.map((a) => (
                <span key={`a-${a}`} className={styles.chip}>
                  {a}
                </span>
              ))}
            </div>
          ) : null}
          {preview.draft.relatedPageIds.length > 0 ? (
            <div className={ops.meta}>关联页面：{preview.draft.relatedPageIds.join("、")}</div>
          ) : null}
          {preview.draft.sources.length > 0 ? (
            <div className={styles.sources}>
              <span className={styles.subtle}>来源：</span>
              {preview.draft.sources.map((s) => (
                <span key={s} className={styles.chip}>
                  {s}
                </span>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
      <div className={ops.note}>以上仅为只读干跑结果，未写入任何页面、提案或错题本。</div>
    </section>
  );
}
