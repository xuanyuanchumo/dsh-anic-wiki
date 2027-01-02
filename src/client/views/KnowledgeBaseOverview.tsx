/**
 * 知识库概况头部（v0.15.0）：从 KnowledgeBasePanel 拆出的详情标题、快捷操作与指标卡。
 * 边界：纯展示组件；不发起请求、不持有状态；操作通过回调透传。
 * 质量属性：FR-29、FR-41、MNT-01。
 */
import panel from "./console-panel.module.css";
import chrome from "./chrome.module.css";
import type { KnowledgeBaseDetailDto } from "../../shared/dto";
import { KNOWLEDGE_BASE_KIND_LABELS } from "../../shared/knowledge-bases";
import { Icon } from "./Icon";

export interface KnowledgeBaseOverviewProps {
  active: KnowledgeBaseDetailDto;
  onSearchKb: (kbId: string) => void;
  onOpenSettings?: () => void;
}

export function KnowledgeBaseOverview(props: KnowledgeBaseOverviewProps) {
  const { active, onSearchKb, onOpenSettings } = props;
  return (
    <>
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
          <span className={panel.statHint}>{active.kb.builtin ? "内置知识库" : "自定义扩展"}</span>
        </div>
        <div className={panel.statCard}>
          <span className={panel.statLabel}>检索范围</span>
          <strong className={panel.statValue}>
            {active.inRecallScope ? (active.recallScopeAll ? "全部" : "已纳入") : "未纳入"}
          </strong>
          <span className={panel.statHint}>逐轮自动召回默认范围</span>
        </div>
      </div>
    </>
  );
}
