/**
 * 状态页“知识库分型”区块：展示内置/扩展知识库计数、默认写入与召回范围，并提供直达检索/知识库页。
 * 边界：只渲染 StatusDto；不发起请求；配置缺失时回退内置知识库摘要。
 * 质量属性：FR-28、FR-40、MNT-01。
 */
import styles from "../workbench.module.css";
import kbStyles from "./status-panel.module.css";
import type { StatusDto } from "../../shared/dto";
import {
  KNOWLEDGE_BASE_KIND_LABELS,
  defaultKnowledgeBaseSummaries,
} from "../../shared/knowledge-bases";
import { Icon, type IconName } from "./Icon";

const KB_ICONS: Record<string, IconName> = {
  general: "general",
  experience: "experience",
  project: "project",
  custom: "custom",
};

export interface KnowledgeBasesSectionProps {
  status: StatusDto | null;
  onSearchKb?: ((kbId: string) => void) | undefined;
  onOpenKb?: ((kbId: string) => void) | undefined;
}

export function KnowledgeBasesSection(props: KnowledgeBasesSectionProps) {
  const { status, onSearchKb, onOpenKb } = props;
  const knowledgeBases = status?.knowledgeBases ?? defaultKnowledgeBaseSummaries();
  const kbConfig = status?.knowledgeBaseConfig;
  const kbLabelOf = (id: string): string => knowledgeBases.find((kb) => kb.id === id)?.label ?? id;
  const recallScope = kbConfig?.recallScope;
  const recallScopeText =
    recallScope === undefined
      ? ""
      : recallScope.length === 0
        ? "全部知识库"
        : recallScope.map(kbLabelOf).join("、");
  const inRecallScope = (id: string): boolean =>
    recallScope !== undefined && (recallScope.length === 0 || recallScope.includes(id));
  return (
    <section className={kbStyles.kbSection} aria-label="知识库分型">
      <div className={kbStyles.sectionHead}>
        <h3 className={kbStyles.sectionTitle}>知识库分型</h3>
        <span className={styles.subtle}>共 {knowledgeBases.length} 个知识库 · 支持配置扩展</span>
      </div>
      {kbConfig ? (
        <div
          className={kbStyles.kbConfigBar}
          data-default-write={kbConfig.defaultWrite}
          data-recall-scope={recallScope?.join(",") ?? ""}
        >
          <span>
            默认写入：<strong>{kbLabelOf(kbConfig.defaultWrite)}</strong>
          </span>
          <span className={kbStyles.kbConfigDivider} aria-hidden="true">
            /
          </span>
          <span>
            逐轮召回：<strong>{recallScopeText}</strong>
          </span>
        </div>
      ) : null}
      <div className={kbStyles.kbGrid}>
        {knowledgeBases.map((kb) => (
          <article key={kb.id} className={kbStyles.kbCard} data-kb-id={kb.id}>
            <div className={kbStyles.kbCardHead}>
              <span className={kbStyles.kbIcon} aria-hidden="true">
                <Icon name={KB_ICONS[kb.kind] ?? "kb"} size={16} />
              </span>
              <div className={kbStyles.kbTitleBlock}>
                <div className={kbStyles.kbTitle}>{kb.label}</div>
                <div className={kbStyles.kbMeta}>
                  {KNOWLEDGE_BASE_KIND_LABELS[kb.kind]} · {kb.id}
                  {kb.builtin ? "" : " · 扩展"}
                </div>
                {kbConfig ? (
                  <div className={kbStyles.kbFlags}>
                    {kb.id === kbConfig.defaultWrite ? (
                      <span className={kbStyles.kbFlagPrimary}>默认写入</span>
                    ) : null}
                    {inRecallScope(kb.id) ? (
                      <span className={kbStyles.kbFlag}>召回范围</span>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
            <p className={kbStyles.kbDesc}>{kb.description}</p>
            <div className={kbStyles.kbCounts}>
              <span>
                <strong>{kb.documents}</strong> 文档
              </span>
              <span>
                <strong>{kb.pages}</strong> 页面
              </span>
              <span>{kb.captureMode === "proposal" ? "提案式捕获" : "仅手动"}</span>
            </div>
            {onOpenKb || onSearchKb ? (
              <div className={kbStyles.kbActionRow}>
                {onOpenKb ? (
                  <button
                    type="button"
                    className={kbStyles.kbAction}
                    onClick={() => onOpenKb(kb.id)}
                    aria-label={`查看${kb.label}知识库详情`}
                  >
                    <Icon name="kb" size={12} />
                    <span>查看知识库</span>
                  </button>
                ) : null}
                {onSearchKb ? (
                  <button
                    type="button"
                    className={kbStyles.kbAction}
                    onClick={() => onSearchKb(kb.id)}
                    aria-label={`在${kb.label}中检索`}
                  >
                    <Icon name="search" size={12} />
                    <span>在检索中筛选</span>
                  </button>
                ) : null}
              </div>
            ) : null}
          </article>
        ))}
      </div>
    </section>
  );
}
