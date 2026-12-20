/**
 * 知识库页面：左侧/顶部知识库选择器 + 当前知识库详情（概况、页面清单、文档清单）。
 * 边界：仅渲染 StatusDto / KnowledgeBaseDetailDto；不发起请求；不展示 sourcePath 等本地路径。
 * 质量属性：FR-29、FR-31、RD-04、MNT-01。
 */
import styles from "../workbench.module.css";
import panel from "./console-panel.module.css";
import chrome from "./chrome.module.css";
import kbPanel from "./kb-panel.module.css";
import type {
  KnowledgeBaseDetailDto,
  KnowledgeBasePageDetailDto,
  KnowledgeBaseSummaryDto,
  StatusDto,
} from "../../shared/dto";
import {
  KNOWLEDGE_BASE_KIND_LABELS,
  defaultKnowledgeBaseSummaries,
} from "../../shared/knowledge-bases";
import { PROJECT_LINKS, PROJECT_REPO_SLUG } from "../../shared/project-info";
import { documentSourceTypeLabel } from "../../shared/document-source";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import { Icon } from "./Icon";
import { KnowledgeBasePageViewer } from "./KnowledgeBasePageViewer";
import { KB_ICONS, PAGE_TYPE_LABELS } from "./kb-view-meta";
import { formatLocalTime } from "../workbench-utils";

export interface KnowledgeBasePanelProps {
  idPrefix?: string;
  status: StatusDto | null;
  selectedKbId: string;
  detail: KnowledgeBaseDetailDto | null;
  limit: number;
  limitOptions: readonly number[];
  loading: boolean;
  err: ErrorInfo | null;
  onSelectKb: (kbId: string) => void;
  onLimitChange: (limit: number) => void;
  onRetry: () => void;
  onSearchKb: (kbId: string) => void;
  onOpenSettings?: () => void;
  selectedPageId?: string | null;
  pageDetail?: KnowledgeBasePageDetailDto | null;
  pageLoading?: boolean;
  pageErr?: ErrorInfo | null;
  onOpenPage?: (pageId: string) => void;
  onClosePage?: () => void;
  onRetryPage?: () => void;
}

export function KnowledgeBasePanel(props: KnowledgeBasePanelProps) {
  const {
    idPrefix = "awiki",
    status,
    selectedKbId,
    detail,
    limit,
    limitOptions,
    loading,
    err,
    onSelectKb,
    onLimitChange,
    onRetry,
    onSearchKb,
    onOpenSettings,
    selectedPageId = null,
    pageDetail = null,
    pageLoading = false,
    pageErr = null,
    onOpenPage,
    onClosePage,
    onRetryPage,
  } = props;
  const kbs: KnowledgeBaseSummaryDto[] =
    status?.knowledgeBases && status.knowledgeBases.length > 0
      ? status.knowledgeBases
      : detail
        ? [detail.kb]
        : defaultKnowledgeBaseSummaries();
  const active = detail && detail.kb.id === selectedKbId ? detail : null;
  const visiblePageDetail =
    pageDetail && active && pageDetail.kbId === active.kb.id ? pageDetail : null;
  const pagePanelOpen = selectedPageId !== null && selectedPageId !== undefined;
  const kbConfig = status?.knowledgeBaseConfig;
  const totalDocuments = kbs.reduce((sum, kb) => sum + kb.documents, 0);
  const totalPages = kbs.reduce((sum, kb) => sum + kb.pages, 0);

  return (
    <div
      className={styles.panel}
      id={`${idPrefix}-panel-kb`}
      role="tabpanel"
      aria-labelledby={`${idPrefix}-tab-kb`}
      aria-busy={loading}
    >
      <section className={kbPanel.hero} aria-label="知识库顶部卡片">
        <div className={kbPanel.heroMain}>
          <span className={kbPanel.heroEyebrow}>ANIC WIKI · 知识库工作台</span>
          <h3 className={panel.sectionTitle}>知识库</h3>
          <p className={panel.sectionHint}>
            按类型隔离沉淀：通用、经验、项目三类内置知识库与配置化扩展；选择知识库查看页面、文档与检索范围。自定义知识库可在设置页新增、编辑或移除。
          </p>
          <div className={kbPanel.heroActions}>
            <a
              className={kbPanel.heroLink}
              href={PROJECT_LINKS.repository}
              target="_blank"
              rel="noreferrer noopener"
              title={`打开 ${PROJECT_REPO_SLUG} 仓库`}
            >
              <Icon name="github" size={14} />
              <span>GitHub 仓库</span>
              <Icon name="external" size={12} />
            </a>
            <a
              className={kbPanel.heroLink}
              href={PROJECT_LINKS.issues}
              target="_blank"
              rel="noreferrer noopener"
              title="在 GitHub 提交问题或建议"
            >
              <Icon name="feedback" size={14} />
              <span>问题反馈</span>
              <Icon name="external" size={12} />
            </a>
            <span className={panel.codeChip}>版本 {status?.version ?? "—"}</span>
          </div>
        </div>
        <div className={kbPanel.heroAside}>
          <div className={kbPanel.heroMetrics}>
            <span className={kbPanel.heroMetric}>
              <strong>{kbs.length}</strong>
              <span>知识库</span>
            </span>
            <span className={kbPanel.heroMetric}>
              <strong>{totalDocuments}</strong>
              <span>文档</span>
            </span>
            <span className={kbPanel.heroMetric}>
              <strong>{totalPages}</strong>
              <span>页面</span>
            </span>
          </div>
          <label className={panel.inlineField}>
            <span>每类显示条数</span>
            <select
              className={panel.select}
              value={limit}
              onChange={(e) => onLimitChange(Number(e.target.value))}
            >
              {limitOptions.map((n) => (
                <option key={n} value={n}>
                  {n} 条
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      <div className={panel.kbSelector} role="group" aria-label="知识库列表">
        {kbs.map((kb) => {
          const selected = kb.id === selectedKbId;
          const isDefault = kbConfig?.defaultWrite === kb.id;
          const inScope =
            kbConfig !== undefined &&
            (kbConfig.recallScope.length === 0 || kbConfig.recallScope.includes(kb.id));
          return (
            <button
              key={kb.id}
              type="button"
              aria-pressed={selected}
              className={selected ? `${panel.kbTile} ${panel.kbTileActive}` : panel.kbTile}
              onClick={() => onSelectKb(kb.id)}
              data-kb-id={kb.id}
            >
              <span className={panel.kbTileHead}>
                <span className={panel.kbTileIcon} aria-hidden="true">
                  <Icon name={KB_ICONS[kb.kind] ?? "kb"} size={15} />
                </span>
                <span className={panel.kbTileTitle}>{kb.label}</span>
              </span>
              <span className={panel.kbTileMeta}>
                {KNOWLEDGE_BASE_KIND_LABELS[kb.kind]} · {kb.id}
                {kb.builtin ? "" : " · 扩展"}
              </span>
              <span className={panel.kbTileCounts}>
                <span>{kb.documents} 文档</span>
                <span>{kb.pages} 页面</span>
                <span>{kb.captureMode === "proposal" ? "提案式捕获" : "仅手动"}</span>
              </span>
              {isDefault || inScope ? (
                <span className={panel.badgeRow}>
                  {isDefault ? <span className={panel.badgeStrong}>默认写入</span> : null}
                  {inScope ? <span className={panel.badge}>召回范围</span> : null}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {err ? (
        <div className={panel.errorWrap}>
          <ErrorBox err={err} onRetry={onRetry} />
          {active ? (
            <div className={styles.subtle}>以下为上次成功获取的知识库详情，可能已过期。</div>
          ) : null}
        </div>
      ) : null}

      {!active && loading ? <div className={styles.empty}>加载知识库详情中…</div> : null}
      {!active && !loading && !err ? (
        <div className={styles.empty}>请选择一个知识库查看详情。</div>
      ) : null}

      {active ? (
        <section className={panel.detail} aria-label={`${active.kb.label}详情`}>
          <div className={panel.detailHead}>
            <div className={panel.detailTitleBlock}>
              <div className={panel.detailTitleRow}>
                <h3 className={panel.detailTitle}>{active.kb.label}</h3>
                <span className={panel.badge}>{KNOWLEDGE_BASE_KIND_LABELS[active.kb.kind]}</span>
                <span className={panel.codeChip}>{active.kb.id}</span>
                {active.isDefaultWrite ? <span className={panel.badgeStrong}>默认写入</span> : null}
                {active.inRecallScope ? (
                  <span className={panel.badge}>
                    召回范围 · {active.recallScopeAll ? "全部知识库" : "已收窄"}
                  </span>
                ) : (
                  <span className={panel.badgeMuted}>不在逐轮召回范围</span>
                )}
              </div>
              <p className={panel.detailDesc}>{active.kb.description || "暂无用途说明。"}</p>
            </div>
            <div className={panel.detailActions}>
              <button
                type="button"
                className={chrome.buttonPrimary}
                onClick={() => onSearchKb(active.kb.id)}
              >
                <Icon name="search" size={13} />
                <span>在检索中筛选</span>
              </button>
              {onOpenSettings ? (
                <button type="button" className={chrome.button} onClick={onOpenSettings}>
                  <Icon name="settings" size={13} />
                  <span>调整知识库配置</span>
                </button>
              ) : null}
            </div>
          </div>

          <div className={panel.statGrid}>
            <div className={panel.statCard}>
              <span className={panel.statLabel}>文档</span>
              <strong className={panel.statValue}>{active.kb.documents}</strong>
              <span className={panel.statHint}>已导入到该知识库</span>
            </div>
            <div className={panel.statCard}>
              <span className={panel.statLabel}>页面</span>
              <strong className={panel.statValue}>{active.kb.pages}</strong>
              <span className={panel.statHint}>已编译的 Wiki 页面</span>
            </div>
            <div className={panel.statCard}>
              <span className={panel.statLabel}>自动捕获</span>
              <strong className={panel.statValue}>
                {active.kb.captureMode === "proposal" ? "提案式" : "仅手动"}
              </strong>
              <span className={panel.statHint}>
                {active.kb.builtin ? "内置知识库" : "自定义扩展"}
              </span>
            </div>
            <div className={panel.statCard}>
              <span className={panel.statLabel}>检索范围</span>
              <strong className={panel.statValue}>
                {active.inRecallScope ? (active.recallScopeAll ? "全部" : "已纳入") : "未纳入"}
              </strong>
              <span className={panel.statHint}>逐轮自动召回默认范围</span>
            </div>
          </div>

          {active.truncated ? (
            <div className={panel.notice} role="status">
              仅显示前 {Math.min(limit, 50)}{" "}
              条页面/文档；可调整上方条数上限或在检索/提案页查看完整结果。
            </div>
          ) : null}

          <div className={panel.twoCol}>
            <section className={panel.subSection} aria-label="页面清单">
              <div className={panel.subHead}>
                <h4 className={panel.subTitle}>页面清单</h4>
                <span className={styles.subtle}>
                  显示 {active.pages.length} / {active.kb.pages}
                </span>
              </div>
              {active.pages.length === 0 ? (
                <div className={panel.emptySmall}>
                  该知识库暂无 Wiki 页面。通过编译或提案审批后，页面会出现在这里。
                </div>
              ) : (
                <ul className={panel.list}>
                  {active.pages.map((page) => {
                    const viewing = selectedPageId === page.pageId;
                    return (
                      <li
                        key={page.pageId}
                        className={
                          viewing ? `${panel.listItem} ${kbPanel.pageItemActive}` : panel.listItem
                        }
                      >
                        <div className={panel.listItemHead}>
                          <span className={panel.listTitle}>{page.title}</span>
                          <span className={panel.badgeMuted}>
                            {PAGE_TYPE_LABELS[page.type] ?? "其他"}
                          </span>
                        </div>
                        {page.summary ? <p className={panel.listDesc}>{page.summary}</p> : null}
                        <div className={panel.listMeta}>
                          <span className={panel.codeChip}>{page.pageId}</span>
                          <span>{page.sources} 来源</span>
                          {page.updated ? (
                            <span>更新于 {formatLocalTime(page.updated)}</span>
                          ) : null}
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
            </section>

            <section className={panel.subSection} aria-label="文档清单">
              <div className={panel.subHead}>
                <h4 className={panel.subTitle}>文档清单</h4>
                <span className={styles.subtle}>
                  显示 {active.documents.length} / {active.kb.documents}
                </span>
              </div>
              {active.documents.length === 0 ? (
                <div className={panel.emptySmall}>
                  该知识库暂无证据文档。可通过 awiki_import 或宿主导入流程补充资料。
                </div>
              ) : (
                <ul className={panel.list}>
                  {active.documents.map((doc) => (
                    <li key={doc.docId} className={panel.listItem}>
                      <div className={panel.listItemHead}>
                        <span className={panel.listTitle}>{doc.sourceName}</span>
                        <span className={panel.badgeMuted}>
                          {documentSourceTypeLabel(doc.sourceType)} · {doc.chunkCount} 片段
                        </span>
                      </div>
                      <div className={panel.listMeta}>
                        <span className={panel.codeChip}>{doc.docId}</span>
                        {doc.importedAt ? (
                          <span>导入于 {formatLocalTime(doc.importedAt)}</span>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          {pagePanelOpen ? (
            <KnowledgeBasePageViewer
              selectedPageId={selectedPageId}
              detail={visiblePageDetail}
              loading={pageLoading}
              err={pageErr}
              {...(onClosePage ? { onClose: onClosePage } : {})}
              {...(onRetryPage ? { onRetry: onRetryPage } : {})}
            />
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
