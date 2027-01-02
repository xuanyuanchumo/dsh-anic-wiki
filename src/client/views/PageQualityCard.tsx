/**
 * 页面质量诊断卡片（v0.17.0，FR-90）：只读展示四维得分、薄弱维度与改进建议。
 * 边界：仅渲染已校验的 KnowledgeBasePageQualityDto；不发起请求、不提供写入控件；旧 Host 缺省时整块隐藏。
 * 质量属性：FR-90、UX-02、SEC-03、MNT-01。
 */
import type {
  KnowledgeBasePageQualityDto,
  KnowledgeBaseQualityDimensionDto,
} from "../../shared/kb-dto";
import q from "./page-quality.module.css";

const DIM_LABELS: Record<KnowledgeBaseQualityDimensionDto, string> = {
  completeness: "完整性",
  traceability: "可追溯性",
  freshness: "时效性",
  connectivity: "连通性",
};

export function PageQualityCard({ quality }: { quality: KnowledgeBasePageQualityDto }) {
  const weak = new Set(quality.weak);
  return (
    <section className={q.card} aria-label="页面质量诊断">
      <div className={q.head}>
        <span className={q.title}>质量诊断</span>
        <span className={q.grade} data-grade={quality.grade}>
          {quality.grade} 级 · {quality.score}/100
        </span>
        {quality.weak.length > 0 ? (
          <span className={q.weak}>
            薄弱：{quality.weak.map((key) => DIM_LABELS[key]).join("、")}
          </span>
        ) : (
          <span className={q.good}>四维均衡</span>
        )}
      </div>
      <div className={q.dims}>
        {quality.dimensions.map((dim) => (
          <span key={dim.key} className={weak.has(dim.key) ? q.dimWeak : q.dim}>
            {DIM_LABELS[dim.key]} {dim.score}/{dim.max}
          </span>
        ))}
      </div>
      {quality.hints.length > 0 ? (
        <>
          <ul className={q.hints} aria-label="改进建议">
            {quality.hints.map((hint, index) => (
              <li key={`${hint.code}-${index}`}>{hint.text}</li>
            ))}
          </ul>
          <p className={q.fixHint}>
            可在对话中调用 awiki_lifecycle（action=update）修订对应字段，经审批后生效。
          </p>
        </>
      ) : null}
    </section>
  );
}
