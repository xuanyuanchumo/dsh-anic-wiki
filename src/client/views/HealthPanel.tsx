/**
 * 健康巡检视图：只读展示冲突候选、适用性缺失、过期/长期未更新候选与工作区基线漂移。
 * 边界：仅渲染 HealthOverviewDto；不提供写入/审批/合并/删除按钮，仅可筛选范围、重试、跳转只读页面或知识库。
 * 质量属性：FR-36、FR-28、FR-30、SEC-06、RD-04。
 */
import styles from "../workbench.module.css";
import hp from "./health-panel.module.css";
import type { HealthOverviewDto } from "../../shared/dto";
import { StorageHealthSection } from "./StorageHealthSection";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import {
  BaselineSection,
  ConflictList,
  MissingList,
  StaleList,
  SummaryCard,
} from "./HealthSections";
import { QualitySection } from "./QualitySection";

export interface HealthPanelProps {
  idPrefix?: string;
  health: HealthOverviewDto | null;
  err: ErrorInfo | null;
  loading: boolean;
  kbFilter: string;
  kbOptions: ReadonlyArray<{ id: string; label: string }>;
  onKbFilterChange: (kb: string) => void;
  onRetry: () => void;
  /** 打开指定知识库的只读页面查看器。 */
  onOpenPage?: (kbId: string, pageId: string) => void;
  /** 打开指定知识库页签。 */
  onOpenKb?: (kbId: string) => void;
}

export function HealthPanel(props: HealthPanelProps) {
  const {
    idPrefix = "awiki",
    health,
    err,
    loading,
    kbFilter,
    kbOptions,
    onKbFilterChange,
    onRetry,
    onOpenPage,
    onOpenKb,
  } = props;
  const drift = health?.baselineDrift ?? null;
  const driftHint = !drift
    ? "未探测"
    : drift.state === "changed"
      ? "需复核旧基线页面"
      : drift.state === "not_imported"
        ? "可生成项目事实基线"
        : "与证据索引一致";
  return (
    <div
      className={styles.panel}
      id={`${idPrefix}-panel-health`}
      role="tabpanel"
      tabIndex={-1}
      aria-labelledby={`${idPrefix}-tab-health`}
      aria-busy={loading}
    >
      <div className={styles.toolbar}>
        <label className={styles.field}>
          <span className={styles.subtle}>知识库范围</span>
          <select
            className={styles.select}
            aria-label="按知识库筛选健康巡检"
            value={kbFilter}
            onChange={(e) => onKbFilterChange(e.target.value)}
          >
            <option value="all">全部知识库</option>
            {kbOptions.map((kb) => (
              <option key={kb.id} value={kb.id}>
                {kb.label}
              </option>
            ))}
          </select>
        </label>
        {health ? (
          <span className={styles.subtle} aria-live="polite">
            巡检时间 {health.generatedAt}
            {health.kb === "all" ? " · 全部知识库" : ` · 范围 ${health.kb}`}
          </span>
        ) : null}
      </div>
      {err ? <ErrorBox err={err} onRetry={onRetry} /> : null}
      {err && health ? (
        <div className={styles.subtle}>以下为上次成功获取的巡检结果，可能已过期。</div>
      ) : null}
      {!health && loading ? <div className={styles.empty}>正在巡检知识库健康状态…</div> : null}
      {!health && !loading && !err ? <div className={styles.empty}>暂无健康巡检数据。</div> : null}
      {health ? (
        <>
          <div className={hp.statGrid} aria-label="健康巡检摘要">
            <SummaryCard
              kind="conflicts"
              label="冲突候选"
              value={health.summary.conflicts}
              hint={health.summary.conflicts > 0 ? "建议人工裁决" : "无同主题冲突"}
              warn={health.summary.conflicts > 0}
            />
            <SummaryCard
              kind="missingApplicability"
              label="适用性标签缺失"
              value={health.summary.missingApplicability}
              hint={health.summary.missingApplicability > 0 ? "建议补充 appliesTo" : "标签完整"}
              warn={health.summary.missingApplicability > 0}
            />
            <SummaryCard
              kind="stale"
              label="过期 / 长期未更新"
              value={health.summary.stale}
              hint={health.summary.stale > 0 ? "建议复核有效期" : "无过期候选"}
              warn={health.summary.stale > 0}
            />
            <SummaryCard
              kind="baseline"
              label="工作区基线"
              value={drift ? drift.affectedPageIds.length : 0}
              hint={driftHint}
              warn={drift?.state === "changed"}
              baselineState={drift?.state}
            />
          </div>
          <div className={styles.subtle}>
            健康巡检仅只读报告，不自动修改页面；冲突裁决与内容更新仍需经编译提案与宿主人工审批。
          </div>
          <BaselineSection drift={drift} onOpenKb={onOpenKb} />
          {health.storage ? <StorageHealthSection storage={health.storage} /> : null}
          <QualitySection quality={health.quality} onOpenPage={onOpenPage} />
          <section className={hp.section} aria-label="冲突候选">
            <div className={hp.sectionHead}>
              <h3 className={hp.sectionTitle}>冲突候选（{health.conflictCandidates.length}）</h3>
              <span className={styles.subtle}>同库同主题最多展示 10 对</span>
            </div>
            {health.conflictCandidates.length === 0 ? (
              <div className={styles.empty}>未发现同主题冲突候选。</div>
            ) : (
              <ConflictList items={health.conflictCandidates} onOpenPage={onOpenPage} />
            )}
          </section>
          <section className={hp.section} aria-label="适用性缺失">
            <div className={hp.sectionHead}>
              <h3 className={hp.sectionTitle}>
                适用性标签缺失（{health.missingApplicability.length}）
              </h3>
              <span className={styles.subtle}>experience / project 页面最多展示 20 项</span>
            </div>
            {health.missingApplicability.length === 0 ? (
              <div className={styles.empty}>未发现适用性标签缺失候选。</div>
            ) : (
              <MissingList items={health.missingApplicability} onOpenPage={onOpenPage} />
            )}
          </section>
          <section className={hp.section} aria-label="过期候选">
            <div className={hp.sectionHead}>
              <h3 className={hp.sectionTitle}>
                过期 / 长期未更新（{health.staleCandidates.length}）
              </h3>
              <span className={styles.subtle}>有效期为当前时间或超过 180 天未更新</span>
            </div>
            {health.staleCandidates.length === 0 ? (
              <div className={styles.empty}>未发现过期或长期未更新候选。</div>
            ) : (
              <StaleList items={health.staleCandidates} onOpenPage={onOpenPage} />
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
