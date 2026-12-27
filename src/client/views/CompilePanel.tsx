/**
 * LLM Wiki 编译视图：编译概览（来源文档/最近编译提案/错题本）+ 只读编译预览。
 * 边界：预览明确不调用 LLM、不写 ErrorBook、不保存提案/页面；正式写入仍需 awiki_compile 与宿主审批。
 * 失败模式：概览/预览失败显示错误框；旧 Host 缺接口时降级提示不阻塞其他页签。
 * 质量属性：FR-58、SEC-06、REL-05、COMPAT-02。
 */
import { useEffect, useState, type FormEvent } from "react";
import styles from "../workbench.module.css";
import chrome from "./chrome.module.css";
import ops from "./ops.module.css";
import type {
  CompileOverviewDto,
  CompilePreviewDto,
  CompilePreviewRequestDto,
} from "../../shared/ops-dto";
import { PROPOSAL_STATUS_LABELS, labelOf } from "./format";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import { buildCompilePreviewInput } from "./compile-preview-form";
import { CompilePreviewResultView } from "./CompilePreviewResultView";

const TYPE_OPTIONS = ["entity", "concept", "comparison", "project", "query", "daily", "other"];

export interface CompilePanelProps {
  idPrefix?: string;
  overview: CompileOverviewDto | null;
  err: ErrorInfo | null;
  loading: boolean;
  kb: string;
  kbOptions: ReadonlyArray<{ id: string; label: string }>;
  onKbChange: (kb: string) => void;
  onRetry: () => void;
  preview: CompilePreviewDto | null;
  previewErr: ErrorInfo | null;
  previewLoading: boolean;
  onPreview: (input: CompilePreviewRequestDto) => void;
  onClearPreview: () => void;
  onOpenProposal?: (proposalId: string) => void;
}

export function CompilePanel(props: CompilePanelProps) {
  const {
    idPrefix = "awiki",
    overview,
    err,
    loading,
    kb,
    kbOptions,
    onKbChange,
    onRetry,
    preview,
    previewErr,
    previewLoading,
    onPreview,
    onClearPreview,
    onOpenProposal,
  } = props;
  const [docId, setDocId] = useState("");
  const [chunkIds, setChunkIds] = useState("");
  const [summary, setSummary] = useState("");
  const [title, setTitle] = useState("");
  const [type, setType] = useState("");
  const [tags, setTags] = useState("");
  const [aliases, setAliases] = useState("");
  const [related, setRelated] = useState("");
  const [localErr, setLocalErr] = useState<string | null>(null);

  // 切换知识库或概览刷新后来源文档已被移除/停用时，清空失效选择，避免把旧 docId 发往 Host。
  useEffect(() => {
    setDocId("");
    setChunkIds("");
    setLocalErr(null);
  }, [kb]);

  useEffect(() => {
    if (!docId || !overview) return;
    if (overview.documents.some((doc) => doc.docId === docId)) return;
    setDocId("");
    setChunkIds("");
  }, [overview, docId]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const built = buildCompilePreviewInput({
      docId,
      chunkIds,
      summary,
      title,
      type,
      tags,
      aliases,
      related,
    });
    if (!built.ok) {
      setLocalErr(built.error);
      return;
    }
    setLocalErr(null);
    onPreview(built.value);
  };

  return (
    <div
      className={styles.panel}
      id={`${idPrefix}-panel-compile`}
      role="tabpanel"
      tabIndex={-1}
      aria-labelledby={`${idPrefix}-tab-compile`}
      aria-busy={loading || previewLoading}
    >
      <div className={styles.toolbar}>
        {kbOptions.length > 0 ? (
          <label className={styles.field}>
            <span className={styles.subtle}>知识库</span>
            <select
              className={styles.select}
              aria-label="编译知识库"
              value={kb}
              onChange={(e) => onKbChange(e.target.value)}
            >
              <option value="">默认写入库</option>
              {kbOptions.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <button type="button" className={chrome.button} onClick={onRetry} disabled={loading}>
          {loading ? "加载中…" : "刷新编译概览"}
        </button>
      </div>
      {err ? <ErrorBox err={err} onRetry={onRetry} /> : null}
      {!overview && loading ? <div className={styles.empty}>加载编译概览…</div> : null}
      {!overview && !loading && !err ? <div className={styles.empty}>暂无编译概览。</div> : null}
      {overview ? (
        <>
          {overview.degraded.length > 0 ? (
            <div className={styles.banner}>编译降级：{overview.degraded.join("、")}</div>
          ) : null}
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
              </span>
            </div>
            <div className={ops.meta}>
              来源文档 {overview.documents.length} 篇{overview.truncated ? "（已截断展示）" : ""}。
              预览不会调用 LLM、不写错题本、不保存提案；正式编译写入请通过 awiki_compile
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
                          onClick={() => {
                            setDocId(doc.docId);
                            setChunkIds("");
                            setLocalErr(null);
                          }}
                        >
                          选为来源
                        </button>
                      </span>
                    </div>
                    <div className={ops.meta}>文档 ID：{doc.docId}</div>
                  </li>
                ))}
              </ul>
            ) : (
              <div className={styles.empty}>当前知识库暂无来源文档，可使用仅摘要预览。</div>
            )}
          </section>
          {overview.recentProposals.length > 0 ? (
            <section className={ops.section} aria-label="最近编译提案">
              <h3 className={ops.sectionTitle}>最近编译提案</h3>
              <ul className={styles.list}>
                {overview.recentProposals.map((item) => (
                  <li key={item.proposalId} className={ops.row}>
                    <div className={ops.rowHead}>
                      <span className={styles.mono}>{item.proposalId}</span>
                      <span className={ops.actions}>
                        <span
                          className={`${styles.badge} ${styles[`status_${item.status}`] ?? ""}`}
                        >
                          {labelOf(PROPOSAL_STATUS_LABELS, item.status)}
                        </span>
                        {onOpenProposal ? (
                          <button
                            type="button"
                            className={chrome.button}
                            onClick={() => onOpenProposal(item.proposalId)}
                          >
                            查看详情
                          </button>
                        ) : null}
                      </span>
                    </div>
                    <div className={ops.meta}>
                      {item.targetPageId} · {item.createdAt}
                    </div>
                    <div className={styles.snippet}>{item.summary}</div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </>
      ) : null}
      <form className={ops.section} onSubmit={submit} aria-label="编译预览表单">
        <div className={ops.sectionHead}>
          <h3 className={ops.sectionTitle}>只读编译预览</h3>
          <div className={ops.actions}>
            <button
              type="button"
              className={chrome.button}
              onClick={onClearPreview}
              disabled={previewLoading || (!preview && !previewErr)}
            >
              清空预览
            </button>
            <button type="submit" className={chrome.button} disabled={previewLoading || !overview}>
              {previewLoading ? "预览中…" : "运行只读预览"}
            </button>
          </div>
        </div>
        <div className={ops.formGrid}>
          <label className={ops.fieldCol}>
            来源文档
            <select value={docId} onChange={(e) => setDocId(e.target.value)}>
              <option value="">（仅使用摘要）</option>
              {(overview?.documents ?? []).map((doc) => (
                <option key={doc.docId} value={doc.docId}>
                  {doc.title}（{doc.chunkCount} 片段）
                </option>
              ))}
            </select>
          </label>
          <label className={ops.fieldCol}>
            片段编号（逗号分隔，可选，最多 12 个）
            <input
              value={chunkIds}
              onChange={(e) => setChunkIds(e.target.value)}
              disabled={!docId}
              placeholder="如 0,1,2"
            />
          </label>
          <label className={ops.fieldCol}>
            页面标题（可选）
            <input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={80}
              placeholder="缺省由编译器推导"
            />
          </label>
          <label className={ops.fieldCol}>
            页面类型（可选）
            <select value={type} onChange={(e) => setType(e.target.value)}>
              <option value="">自动推断</option>
              {TYPE_OPTIONS.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>
          <label className={ops.fieldCol}>
            标签（逗号分隔，可选）
            <input value={tags} onChange={(e) => setTags(e.target.value)} />
          </label>
          <label className={ops.fieldCol}>
            别名（逗号分隔，可选）
            <input value={aliases} onChange={(e) => setAliases(e.target.value)} />
          </label>
          <label className={ops.fieldCol}>
            关联页面 ID（逗号分隔，可选，最多 5 个）
            <input value={related} onChange={(e) => setRelated(e.target.value)} />
          </label>
        </div>
        <label className={ops.fieldCol}>
          摘要或补充说明（未选来源文档时必填，最多 4000 字符）
          <textarea value={summary} onChange={(e) => setSummary(e.target.value)} maxLength={4000} />
        </label>
        {localErr ? (
          <div className={styles.error} role="alert">
            {localErr}
          </div>
        ) : null}
      </form>
      {previewErr ? <ErrorBox err={previewErr} /> : null}
      {preview ? <CompilePreviewResultView preview={preview} /> : null}
    </div>
  );
}
