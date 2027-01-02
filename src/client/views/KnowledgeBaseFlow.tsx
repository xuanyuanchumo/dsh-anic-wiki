/**
 * 知识库流转与分类区（v0.14.0 从 KnowledgeBasePanel 拆分）：
 * 1) 四阶段链路（入库 → 检索/召回 → 编译 → 提案治理）与工具指引；
 * 2) 页面类型 / 文档来源分类 chips。
 * 边界：只渲染 DTO 与回调；旧 Host 缺 flow/classification 时整块隐藏。
 */
import chrome from "./chrome.module.css";
import flow from "./flow.module.css";
import panel from "./console-panel.module.css";
import type { KnowledgeBaseDetailDto } from "../../shared/dto";
import {
  DOCUMENT_SOURCE_LABELS,
  DOCUMENT_SOURCE_TYPES,
  documentSourceTypeLabel,
} from "../../shared/document-source";
import { PAGE_TYPE_LABELS, PAGE_TYPES } from "../../shared/page-types";

export interface KnowledgeBaseFlowProps {
  active: KnowledgeBaseDetailDto;
  onSearchKb: (kbId: string) => void;
  onOpenRecall?: (kbId: string) => void;
  onOpenCompile?: (kbId: string) => void;
  onOpenProposals?: (kbId: string) => void;
}

export function KnowledgeBaseFlow(props: KnowledgeBaseFlowProps) {
  const { active, onSearchKb, onOpenRecall, onOpenCompile, onOpenProposals } = props;
  const data = active.flow;
  if (!data) return null;
  return (
    <section className={flow.flow} aria-label="知识流转链路">
      <div className={flow.flowHead}>
        <h4 className={flow.flowTitle}>知识流转链路 · 入库 → 检索/召回 → 编译 → 提案治理</h4>
        <span className={panel.badgeMuted}>
          {data.pendingProposals > 0 ? `${data.pendingProposals} 条提案待审` : "无待审提案"}
        </span>
      </div>
      <div className={flow.stages}>
        <div className={flow.stage}>
          <div className={flow.stageHead}>
            <span className={flow.stageNum}>1</span>
            <span>资料入库</span>
          </div>
          <span className={flow.stageCount}>
            {data.documents} 文档 · {data.chunks} 片段
          </span>
          <p className={flow.stageDesc}>awiki_import / 知识包导入后立即可检索与召回。</p>
          <div className={flow.stageActions}>
            <button
              type="button"
              className={chrome.smallButton}
              onClick={() => onSearchKb(active.kb.id)}
            >
              检索本库
            </button>
          </div>
        </div>
        <div className={flow.stage}>
          <div className={flow.stageHead}>
            <span className={flow.stageNum}>2</span>
            <span>召回与引用</span>
          </div>
          <span className={flow.stageCount}>逐轮自动召回</span>
          <p className={flow.stageDesc}>召回页可回放实际注入的页面/证据，并直达原文。</p>
          <div className={flow.stageActions}>
            {onOpenRecall ? (
              <button
                type="button"
                className={chrome.smallButton}
                onClick={() => onOpenRecall(active.kb.id)}
              >
                查看召回记录
              </button>
            ) : null}
            <button
              type="button"
              className={chrome.smallButton}
              onClick={() => onSearchKb(active.kb.id)}
            >
              检索本库
            </button>
          </div>
        </div>
        <div className={flow.stage}>
          <div className={flow.stageHead}>
            <span className={flow.stageNum}>3</span>
            <span>编译成页</span>
          </div>
          <span className={flow.stageCount}>{data.pages} 页面</span>
          <p className={flow.stageDesc}>
            从来源文档编译 Wiki 页面；中文标题生成中文 Markdown 文件名。
          </p>
          <div className={flow.stageActions}>
            {onOpenCompile ? (
              <button
                type="button"
                className={chrome.smallButton}
                onClick={() => onOpenCompile(active.kb.id)}
              >
                打开编译
              </button>
            ) : null}
          </div>
        </div>
        <div className={flow.stage}>
          <div className={flow.stageHead}>
            <span className={flow.stageNum}>4</span>
            <span>提案与落库</span>
          </div>
          <span className={flow.stageCount}>
            {data.pendingProposals} 待审 / {data.totalProposals} 全部
          </span>
          <p className={flow.stageDesc}>编译/捕获产生提案，经宿主审批后提交并重建索引。</p>
          <div className={flow.stageActions}>
            {onOpenProposals ? (
              <button
                type="button"
                className={chrome.smallButton}
                onClick={() => onOpenProposals(active.kb.id)}
              >
                查看提案
              </button>
            ) : null}
          </div>
        </div>
      </div>
      <details className={flow.guide}>
        <summary>入库流程与工具指引</summary>
        <ol className={flow.guideList}>
          <li>
            导入资料：通过 <code>awiki_import</code>（本地路径或 URL，指定知识库 kb）写入证据索引；
            知识包可在状态页受控启停/重导入。
          </li>
          <li>
            检索与召回：在检索页同时查看 Wiki 页面命中与证据片段；DSH 会话经{" "}
            <code>awiki_recall</code> 自动召回并记录 trace。
          </li>
          <li>
            编译页面：在编译页运行只读预览，再通过 <code>awiki_compile</code> 生成提案；页面逻辑 ID
            保持 ASCII，中文标题落盘为中文 Markdown 文件名。
          </li>
          <li>
            提案治理：在提案页按状态/类型/知识库筛选并查看来源；审批、拒绝和写入由宿主审批通道与{" "}
            <code>awiki_proposal</code> 完成。
          </li>
        </ol>
      </details>
    </section>
  );
}

export interface KnowledgeClassificationFiltersProps {
  active: KnowledgeBaseDetailDto;
  pageType: string;
  docType: string;
  onPageTypeChange?: (pageType: string) => void;
  onDocTypeChange?: (docType: string) => void;
}

export function KnowledgeClassificationFilters(props: KnowledgeClassificationFiltersProps) {
  const { active, pageType, docType, onPageTypeChange, onDocTypeChange } = props;
  const classification = active.classification;
  if (!classification) return null;
  return (
    <div className={flow.filters} aria-label="知识库分类筛选">
      <div className={flow.filterRow} role="group" aria-label="页面类型分类">
        <span className={flow.filterLabel}>页面分类</span>
        <button
          type="button"
          aria-pressed={pageType === "all"}
          className={pageType === "all" ? `${flow.chipButton} ${flow.chipActive}` : flow.chipButton}
          onClick={() => onPageTypeChange?.("all")}
        >
          全部 {active.kb.pages}
        </button>
        {PAGE_TYPES.filter(
          (type) => (classification.pagesByType[type] ?? 0) > 0 || pageType === type,
        ).map((type) => (
          <button
            key={type}
            type="button"
            aria-pressed={pageType === type}
            className={
              pageType === type ? `${flow.chipButton} ${flow.chipActive}` : flow.chipButton
            }
            onClick={() => onPageTypeChange?.(type)}
          >
            {PAGE_TYPE_LABELS[type]} {classification.pagesByType[type] ?? 0}
          </button>
        ))}
      </div>
      <div className={flow.filterRow} role="group" aria-label="文档来源分类">
        <span className={flow.filterLabel}>文档分类</span>
        <button
          type="button"
          aria-pressed={docType === "all"}
          className={docType === "all" ? `${flow.chipButton} ${flow.chipActive}` : flow.chipButton}
          onClick={() => onDocTypeChange?.("all")}
        >
          全部 {active.kb.documents}
        </button>
        {DOCUMENT_SOURCE_TYPES.filter(
          (type) => (classification.documentsBySourceType[type] ?? 0) > 0 || docType === type,
        ).map((type) => (
          <button
            key={type}
            type="button"
            aria-pressed={docType === type}
            className={docType === type ? `${flow.chipButton} ${flow.chipActive}` : flow.chipButton}
            onClick={() => onDocTypeChange?.(type)}
          >
            {DOCUMENT_SOURCE_LABELS[type] ?? documentSourceTypeLabel(type)}{" "}
            {classification.documentsBySourceType[type] ?? 0}
          </button>
        ))}
      </div>
    </div>
  );
}
