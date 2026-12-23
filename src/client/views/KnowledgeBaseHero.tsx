/**
 * 知识库页顶部 hero 卡片：仓库/问题反馈外链、版本 chip、三类统计与每类显示条数。
 * 职责：纯展示 + 受控 select；不发起请求、不持有数据。
 * 边界：仅渲染传入的计数与版本；不展示本地路径；外链一律 `target="_blank"` + `noopener`。
 * 质量属性：FR-30、FR-31、MNT-02、RD-04。
 */
import panel from "./console-panel.module.css";
import kbPanel from "./kb-panel.module.css";
import { PROJECT_LINKS, PROJECT_REPO_SLUG } from "../../shared/project-info";
import { Icon } from "./Icon";

export interface KnowledgeBaseHeroProps {
  version: string | undefined;
  kbCount: number;
  totalDocuments: number;
  totalPages: number;
  limit: number;
  limitOptions: readonly number[];
  onLimitChange: (limit: number) => void;
}

/** 知识库页顶部 hero：统计 + 外链 + 每类显示条数。 */
export function KnowledgeBaseHero(props: KnowledgeBaseHeroProps) {
  const { version, kbCount, totalDocuments, totalPages, limit, limitOptions, onLimitChange } =
    props;
  return (
    <section className={kbPanel.hero} aria-label="知识库顶部卡片">
      <div className={kbPanel.heroMain}>
        <span className={kbPanel.heroEyebrow}>ANIC WIKI · 知识库工作台</span>
        <h3 className={panel.sectionTitle}>知识库</h3>
        <p className={panel.sectionHint}>
          按类型隔离：通用/经验/项目三类内置库与配置化扩展；分页查看页面与文档，进入学习/审阅阅读器并按需调用
          DSH 宿主模型辅助理解。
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
          <span className={panel.codeChip}>版本 {version ?? "—"}</span>
        </div>
      </div>
      <div className={kbPanel.heroAside}>
        <div className={kbPanel.heroMetrics}>
          <span className={kbPanel.heroMetric}>
            <strong>{kbCount}</strong>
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
  );
}
