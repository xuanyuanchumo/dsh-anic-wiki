/**
 * LLM Wiki 编译视图：编译概览（来源文档/最近编译提案/错题本）+ 只读编译预览。
 * 边界：预览明确不调用 LLM、不写 ErrorBook、不保存提案/页面；正式写入仍需 awiki_compile 与宿主审批。
 * 失败模式：概览/预览失败显示错误框；旧 Host 缺接口时降级提示不阻塞其他页签。
 * 质量属性：FR-58、SEC-06、REL-05、COMPAT-02。
 */
import { useState, type FormEvent } from "react";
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

const TYPE_OPTIONS = ["entity", "concept", "comparison", "project", "query", "daily", "other"];

function splitList(raw: string): string[] | undefined {
  const items = raw
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length > 0 ? items : undefined;
}

function parseChunkIds(raw: string): { ids?: number[]; error?: string } {
  const tokens = raw
    .split(/[,\s，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (tokens.length === 0) return {};
  const ids: number[] = [];
  for (const token of tokens) {
    if (!/^\d{1,9}$/.test(token)) return { error: "片段编号必须是非负整数" };
    const n = Number(token);
    if (!ids.includes(n)) ids.push(n);
  }
  if (ids.length > 12) return { error: "最多选择 12 个片段" };
  return { ids };
}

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

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = parseChunkIds(chunkIds);
    if (parsed.error) {
      setLocalErr(parsed.error);
      return;
    }
    if (parsed.ids && !docId) {
      setLocalErr("指定片段编号前需先选择来源文档");
      return;
    }
    if (!docId && !summary.trim()) {
      setLocalErr("请选择来源文档或填写摘要");
      return;
    }
    setLocalErr(null);
    const input: CompilePreviewRequestDto = {};
    if (docId) input.docId = docId;
    if (parsed.ids) input.chunkIds = parsed.ids;
    if (summary.trim()) input.summary = summary.trim();
    if (title.trim()) input.title = title.trim();
    if (type) input.type = type;
    const tagList = splitList(tags);
    if (tagList) input.tags = tagList;
    const aliasList = splitList(aliases);
    if (aliasList) input.aliases = aliasList;
    const relatedList = splitList(related);
    if (relatedList) input.relatedPageIds = relatedList;
    onPreview(input);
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
      {preview ? (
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
              {preview.draft.bodyTruncated ? (
                <div className={ops.meta}>正文已截断展示。</div>
              ) : null}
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
      ) : null}
    </div>
  );
}
