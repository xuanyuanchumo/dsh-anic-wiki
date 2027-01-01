/**
 * 知识质量评分只读区块：四维均分、等级分布与低质量页面列表（不提供写入操作）。
 * 边界：仅渲染 HealthQualityDto，缺失时降级提示；仅触发只读页面跳转回调。
 * 质量属性：FR-81、FR-36、SEC-06、RD-04。
 */
import styles from "../workbench.module.css";
import hp from "./health-panel.module.css";
import type { HealthQualityDto } from "../../shared/dto";
import { PAGE_TYPE_LABELS } from "./kb-view-meta";
import { PageAction } from "./HealthSections";
const QUALITY_DIMENSION_LABELS: Record<string, string> = {
  completeness: "完整性",
  traceability: "可追溯性",
  freshness: "时效性",
  connectivity: "连通性",
};
const QUALITY_GRADE_LABELS: Record<string, string> = {
  A: "A 优秀",
  B: "B 良好",
  C: "C 待提升",
  D: "D 薄弱",
  none: "暂无页面",
};

export function QualitySection(props: {
  quality: HealthQualityDto | undefined;
  onOpenPage?: ((kbId: string, pageId: string) => void) | undefined;
}) {
  const { quality } = props;
  if (!quality) {
    return (
      <section className={hp.section} aria-label="知识质量">
        <div className={hp.sectionHead}>
          <h3 className={hp.sectionTitle}>知识质量</h3>
        </div>
        <div className={styles.empty}>当前宿主未提供知识质量评分。</div>
      </section>
    );
  }
  return (
    <section className={hp.section} aria-label="知识质量">
      <div className={hp.sectionHead}>
        <h3 className={hp.sectionTitle}>知识质量</h3>
        <span className={styles.subtle}>
          四维评分：完整性 40 · 可追溯性 25 · 时效性 20 · 连通性 15
        </span>
      </div>
      {quality.pages === 0 ? (
        <div className={styles.empty}>暂无未取代页面可供质量评估。</div>
      ) : (
        <>
          <div className={hp.baselineCard} data-health-quality-summary="1">
            <div className={hp.itemHead}>
              <span className={hp.itemTitle}>综合质量均分 {quality.averageScore} / 100</span>
              <span className={hp.badges}>
                <span className={`${hp.badge}${quality.grade === "D" ? ` ${hp.badgeWarn}` : ""}`}>
                  {QUALITY_GRADE_LABELS[quality.grade] ?? quality.grade}
                </span>
                <span className={hp.badge}>页面 {quality.pages}</span>
                <span
                  className={`${hp.badge}${quality.lowQualityCount > 0 ? ` ${hp.badgeWarn}` : ""}`}
                >
                  低质量 {quality.lowQualityCount}
                </span>
              </span>
            </div>
            <div className={hp.badges}>
              {Object.entries(QUALITY_DIMENSION_LABELS).map(([key, label]) => (
                <span key={key} className={hp.badge}>
                  {label}{" "}
                  {quality.dimensionAverages[key as keyof typeof quality.dimensionAverages] ?? 0}
                </span>
              ))}
            </div>
            <div className={hp.detail}>
              A {quality.gradeCounts.A} · B {quality.gradeCounts.B} · C {quality.gradeCounts.C} · D{" "}
              {quality.gradeCounts.D}
            </div>
          </div>
          <div className={styles.subtle}>
            质量分仅用于定位治理重点，低质量页面建议先补全章节、来源与关联链接后重新运行
            awiki_lint。
          </div>
          {quality.lowQuality.length > 0 ? (
            <ul className={hp.list} aria-label="低质量页面清单">
              {quality.lowQuality.map((item) => (
                <li
                  key={`${item.kbId}|${item.pageId}`}
                  className={hp.item}
                  data-health-quality-low="1"
                >
                  <div className={hp.itemHead}>
                    <span className={hp.itemTitle}>{item.title || item.pageId}</span>
                    <span className={hp.badges}>
                      <span className={`${hp.badge} ${hp.badgeWarn}`}>
                        {item.grade} · {item.score}
                      </span>
                      <span className={hp.badge}>{PAGE_TYPE_LABELS[item.type] ?? item.type}</span>
                      <span className={hp.badge}>{item.kbId}</span>
                    </span>
                  </div>
                  <div className={hp.detail}>
                    薄弱维度：
                    {item.weak.length > 0
                      ? item.weak.map((w) => QUALITY_DIMENSION_LABELS[w] ?? w).join("、")
                      : "无"}
                  </div>
                  <div className={hp.itemFoot}>
                    <span className={styles.mono}>{item.pageId}</span>
                    <PageAction
                      kbId={item.kbId}
                      pageId={item.pageId}
                      title={item.title}
                      onOpenPage={props.onOpenPage}
                    />
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <div className={styles.empty}>未发现低质量页面。</div>
          )}
        </>
      )}
    </section>
  );
}
