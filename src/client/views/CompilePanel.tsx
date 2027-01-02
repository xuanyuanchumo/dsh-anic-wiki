/**
 * LLM Wiki 编译视图：编译概览（来源文档/最近编译提案/错题本）+ 只读编译预览。
 * 边界：预览明确不调用 LLM、不写 ErrorBook、不保存提案/页面；正式写入仍需 awiki_compile 与宿主审批。
 * 失败模式：概览/预览失败显示错误框；旧 Host 缺接口时降级提示不阻塞其他页签。
 * 质量属性：FR-58、SEC-06、REL-05、COMPAT-02。
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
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
import { CompileOverviewSection } from "./CompileOverviewSection";
import { buildCompilePreviewInput } from "./compile-preview-form";
import { CompilePreviewResultView } from "./CompilePreviewResultView";
import { PAGE_TYPE_LABELS, PAGE_TYPES } from "../../shared/page-types";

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
  /** 来源文档分页（v0.14.0；旧 Host 缺省 pagination 时隐藏分页）。 */
  onPageChange?: (page: number) => void;
  /** 跨视图联动：打开来源文档 / 当前知识库 / 该库全部提案（v0.14.0）。 */
  onOpenDocument?: (kbId: string, docId: string) => void;
  onOpenKb?: (kbId: string) => void;
  onOpenProposals?: (kbId: string) => void;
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
    onPageChange,
    onOpenDocument,
    onOpenKb,
    onOpenProposals,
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
  const lastPagedPageRef = useRef<number | undefined>(undefined);

  // 切换知识库时清空旧选择，避免把其它库的 docId 发往 Host。
  useEffect(() => {
    setDocId("");
    setChunkIds("");
    setLocalErr(null);
    lastPagedPageRef.current = undefined;
  }, [kb]);

  // 同页刷新且来源文档消失时清空失效选择；仅因翻页离开当前页时保留已选来源，
  // 避免分页场景下选中文档后翻页查看文档列表时丢失选择。
  useEffect(() => {
    const page = overview?.pagination?.page;
    const pagedAway =
      page !== undefined &&
      lastPagedPageRef.current !== undefined &&
      page !== lastPagedPageRef.current;
    if (overview?.pagination) lastPagedPageRef.current = page;
    if (!docId || !overview) return;
    if (overview.documents.some((doc) => doc.docId === docId)) return;
    if (pagedAway) return;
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
          <CompileOverviewSection
            overview={overview}
            loading={loading}
            onPickDoc={(nextDocId) => {
              setDocId(nextDocId);
              setChunkIds("");
              setLocalErr(null);
            }}
            {...(onPageChange ? { onPageChange } : {})}
            {...(onOpenDocument ? { onOpenDocument } : {})}
            {...(onOpenKb ? { onOpenKb } : {})}
            {...(onOpenProposals ? { onOpenProposals } : {})}
          />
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
              {docId && !(overview?.documents ?? []).some((doc) => doc.docId === docId) ? (
                <option value={docId}>已选来源文档（{docId}）</option>
              ) : null}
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
              {PAGE_TYPES.map((t) => (
                <option key={t} value={t}>
                  {PAGE_TYPE_LABELS[t]}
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
