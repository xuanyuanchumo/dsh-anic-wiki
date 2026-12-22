/**
 * 知识库页面：知识库选择器 + 当前库详情（概况、分页页面/文档清单）+ 学习/审阅阅读器。
 * 边界：仅渲染 StatusDto / 只读 DTO；不发起请求；不展示 sourcePath 等本地路径；模型调用仅透传显式动作。
 * 质量属性：FR-29、FR-31、FR-39、FR-40、FR-41、RD-04、MNT-01。
 */
import styles from "../workbench.module.css";
import panel from "./console-panel.module.css";
import chrome from "./chrome.module.css";
import kbPanel from "./kb-panel.module.css";
import type {
  KnowledgeBaseDetailDto,
  KnowledgeBaseDocumentDetailDto,
  KnowledgeBasePageDetailDto,
  KnowledgeBaseStudyRequestDto,
  KnowledgeBaseStudyResultDto,
  KnowledgeBaseSummaryDto,
  StatusDto,
} from "../../shared/dto";
import {
  KNOWLEDGE_BASE_KIND_LABELS,
  defaultKnowledgeBaseSummaries,
} from "../../shared/knowledge-bases";
import { PROJECT_LINKS, PROJECT_REPO_SLUG } from "../../shared/project-info";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import { Icon } from "./Icon";
import { KnowledgeBaseLists } from "./KnowledgeBaseLists";
import { KnowledgeBaseDocumentViewer } from "./KnowledgeBaseDocumentViewer";
import { KnowledgeBasePageViewer } from "./KnowledgeBasePageViewer";
import { KB_ICONS } from "./kb-view-meta";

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
  page?: number;
  docPage?: number;
  onPageChange?: (page: number) => void;
  onDocPageChange?: (page: number) => void;
  selectedPageId?: string | null;
  pageDetail?: KnowledgeBasePageDetailDto | null;
  pageLoading?: boolean;
  pageErr?: ErrorInfo | null;
  onOpenPage?: (pageId: string) => void;
  onClosePage?: () => void;
  onRetryPage?: () => void;
  selectedDocId?: string | null;
  docDetail?: KnowledgeBaseDocumentDetailDto | null;
  docLoading?: boolean;
  docErr?: ErrorInfo | null;
  onOpenDocument?: (docId: string) => void;
  onCloseDocument?: () => void;
  onRetryDocument?: () => void;
  onDocChunkPageChange?: (page: number) => void;
  studyResult?: KnowledgeBaseStudyResultDto | null;
  studyErr?: ErrorInfo | null;
  studyLoading?: boolean;
  onStudy?: (input: KnowledgeBaseStudyRequestDto) => void | Promise<void>;
  /** 引用定位目标片段（v0.8.0）：由上层检索定位/引用跳转设置，文档阅读器高亮对应片段。 */
  focusChunkId?: number | null;
  /** 点击页面正文/来源/学习辅助中的引用锚点时定位同库原文片段。 */
  onOpenCitation?: (docId: string, chunkId: number) => void;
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
    page = 1,
    docPage = 1,
    onPageChange,
    onDocPageChange,
    selectedPageId = null,
    pageDetail = null,
    pageLoading = false,
    pageErr = null,
    onOpenPage,
    onClosePage,
    onRetryPage,
    selectedDocId = null,
    docDetail = null,
    docLoading = false,
    docErr = null,
    onOpenDocument,
    onCloseDocument,
    onRetryDocument,
    onDocChunkPageChange,
    studyResult = null,
    studyErr = null,
    studyLoading = false,
    onStudy,
    focusChunkId = null,
    onOpenCitation,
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
  const visibleDocDetail =
    docDetail && active && docDetail.kbId === active.kb.id ? docDetail : null;
  const pagePanelOpen = selectedPageId !== null && selectedPageId !== undefined;
  const docPanelOpen = selectedDocId !== null && selectedDocId !== undefined;
  const kbConfig = status?.knowledgeBaseConfig;
  const totalDocuments = kbs.reduce((sum, kb) => sum + kb.documents, 0);
  const totalPages = kbs.reduce((sum, kb) => sum + kb.pages, 0);
  const pageIndex =
    active && selectedPageId ? active.pages.findIndex((p) => p.pageId === selectedPageId) : -1;
  const prevPage = active && pageIndex > 0 ? (active.pages[pageIndex - 1] ?? null) : null;
  const nextPage =
    active && pageIndex >= 0 && pageIndex < active.pages.length - 1
      ? (active.pages[pageIndex + 1] ?? null)
      : null;
  const docIndex =
    active && selectedDocId ? active.documents.findIndex((d) => d.docId === selectedDocId) : -1;
  const prevDoc = active && docIndex > 0 ? (active.documents[docIndex - 1] ?? null) : null;
  const nextDoc =
    active && docIndex >= 0 && docIndex < active.documents.length - 1
      ? (active.documents[docIndex + 1] ?? null)
      : null;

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
            按类型隔离沉淀：通用、经验、项目三类内置知识库与配置化扩展；选择知识库分页查看页面与文档，进入学习/审阅阅读器并可按需调用
            DSH 宿主模型辅助理解。内置 Java 与 DSH 官方资料离线摘要会自动导入通用知识库。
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

          <KnowledgeBaseLists
            active={active}
            limit={limit}
            loading={loading}
            selectedPageId={selectedPageId}
            selectedDocId={selectedDocId}
            onOpenPage={onOpenPage}
            onOpenDocument={onOpenDocument}
            onPageChange={onPageChange}
            onDocPageChange={onDocPageChange}
          />

          {docPanelOpen ? (
            <KnowledgeBaseDocumentViewer
              selectedDocId={selectedDocId}
              detail={visibleDocDetail}
              loading={docLoading}
              err={docErr}
              kbId={active.kb.id}
              prevDoc={prevDoc ? { docId: prevDoc.docId, sourceName: prevDoc.sourceName } : null}
              nextDoc={nextDoc ? { docId: nextDoc.docId, sourceName: nextDoc.sourceName } : null}
              {...(onOpenDocument ? { onOpenDocument } : {})}
              {...(onCloseDocument ? { onClose: onCloseDocument } : {})}
              {...(onRetryDocument ? { onRetry: onRetryDocument } : {})}
              {...(onDocChunkPageChange ? { onChunkPageChange: onDocChunkPageChange } : {})}
              studyResult={studyResult}
              studyErr={studyErr}
              studyLoading={studyLoading}
              {...(onStudy ? { onStudy } : {})}
              focusChunkId={focusChunkId}
              {...(onOpenCitation ? { onOpenCitation } : {})}
            />
          ) : pagePanelOpen ? (
            <KnowledgeBasePageViewer
              selectedPageId={selectedPageId}
              detail={visiblePageDetail}
              loading={pageLoading}
              err={pageErr}
              kbId={active.kb.id}
              prevPage={prevPage ? { pageId: prevPage.pageId, title: prevPage.title } : null}
              nextPage={nextPage ? { pageId: nextPage.pageId, title: nextPage.title } : null}
              {...(onOpenPage ? { onOpenPage } : {})}
              {...(onClosePage ? { onClose: onClosePage } : {})}
              {...(onRetryPage ? { onRetry: onRetryPage } : {})}
              studyResult={studyResult}
              studyErr={studyErr}
              studyLoading={studyLoading}
              {...(onStudy ? { onStudy } : {})}
              {...(onOpenCitation ? { onOpenCitation } : {})}
            />
          ) : null}
          <span className={styles.subtle}>
            当前页 {page} · 文档页 {docPage}；阅读器仅只读展示，学习辅助结果不会写入知识库。
          </span>
        </section>
      ) : null}
    </div>
  );
}
