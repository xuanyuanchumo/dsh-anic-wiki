/**
 * 健康巡检视图：只读展示冲突候选、适用性缺失、过期/长期未更新候选与工作区基线漂移。
 * 边界：仅渲染 HealthOverviewDto；不提供写入/审批/合并/删除按钮，仅可筛选范围、重试、跳转只读页面或知识库。
 * 质量属性：FR-36、FR-28、FR-30、SEC-06、RD-04。
 */
import styles from "../workbench.module.css";
import chrome from "./chrome.module.css";
import hp from "./health-panel.module.css";
import type {
  HealthBaselineDriftDto,
  HealthOverviewDto,
  HealthConflictDto,
  HealthMissingApplicabilityDto,
  HealthStaleDto,
} from "../../shared/dto";
import { StorageHealthSection } from "./StorageHealthSection";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import {
  HEALTH_BASELINE_LABELS as BASELINE_STATE_LABELS,
  HEALTH_CONFLICT_LABELS as CONFLICT_KIND_LABELS,
  HEALTH_STALE_LABELS as STALE_REASON_LABELS,
  PAGE_TYPE_LABELS,
} from "./kb-view-meta";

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

function SummaryCard(props: {
  kind: string;
  label: string;
  value: number;
  hint: string;
  warn: boolean;
  baselineState?: string | undefined;
}) {
  return (
    <div
      className={props.warn ? `${hp.statCard} ${hp.statWarn}` : hp.statCard}
      data-health-summary={props.kind}
      {...(props.baselineState ? { "data-health-baseline-state": props.baselineState } : {})}
    >
      <span className={hp.statLabel}>{props.label}</span>
      <strong className={hp.statValue}>{props.value}</strong>
      <span className={hp.statHint}>{props.hint}</span>
    </div>
  );
}

function PageAction(props: {
  kbId: string;
  pageId: string;
  title: string;
  onOpenPage?: ((kbId: string, pageId: string) => void) | undefined;
}) {
  if (!props.onOpenPage) return null;
  return (
    <button
      type="button"
      className={chrome.smallButton}
      onClick={() => props.onOpenPage?.(props.kbId, props.pageId)}
      aria-label={`查看页面 ${props.title || props.pageId}`}
    >
      查看页面
    </button>
  );
}

function ConflictList(props: {
  items: HealthConflictDto[];
  onOpenPage?: ((kbId: string, pageId: string) => void) | undefined;
}) {
  return (
    <ul className={hp.list} aria-label="冲突候选清单">
      {props.items.map((item) => (
        <li
          key={`${item.pageIds[0]}|${item.pageIds[1]}`}
          className={hp.item}
          data-health-conflict={item.kind}
        >
          <div className={hp.itemHead}>
            <span className={hp.itemTitle}>
              {item.titles[0] || item.pageIds[0]} / {item.titles[1] || item.pageIds[1]}
            </span>
            <span className={hp.badges}>
              <span className={`${hp.badge} ${hp.badgeWarn}`}>
                {CONFLICT_KIND_LABELS[item.kind] ?? item.kind}
              </span>
              <span className={hp.badge}>{item.kbId}</span>
            </span>
          </div>
          <div className={hp.detail}>{item.detail}</div>
          <div className={hp.itemFoot}>
            <span className={styles.mono}>
              {item.pageIds[0]} · {item.pageIds[1]}
            </span>
            <span className={hp.actions}>
              <PageAction
                kbId={item.kbId}
                pageId={item.pageIds[0]}
                title={item.titles[0]}
                onOpenPage={props.onOpenPage}
              />
              <PageAction
                kbId={item.kbId}
                pageId={item.pageIds[1]}
                title={item.titles[1]}
                onOpenPage={props.onOpenPage}
              />
            </span>
          </div>
        </li>
      ))}
    </ul>
  );
}

function MissingList(props: {
  items: HealthMissingApplicabilityDto[];
  onOpenPage?: ((kbId: string, pageId: string) => void) | undefined;
}) {
  return (
    <ul className={hp.list} aria-label="适用性缺失清单">
      {props.items.map((item) => (
        <li key={`${item.kbId}|${item.pageId}`} className={hp.item} data-health-missing="1">
          <div className={hp.itemHead}>
            <span className={hp.itemTitle}>{item.title || item.pageId}</span>
            <span className={hp.badges}>
              <span className={hp.badge}>{PAGE_TYPE_LABELS[item.type] ?? item.type}</span>
              <span className={hp.badge}>{item.kbId}</span>
            </span>
          </div>
          <div className={hp.detail}>{item.detail}</div>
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
  );
}

function StaleList(props: {
  items: HealthStaleDto[];
  onOpenPage?: ((kbId: string, pageId: string) => void) | undefined;
}) {
  return (
    <ul className={hp.list} aria-label="过期候选清单">
      {props.items.map((item) => (
        <li
          key={`${item.kbId}|${item.pageId}|${item.reason}`}
          className={hp.item}
          data-health-stale={item.reason}
        >
          <div className={hp.itemHead}>
            <span className={hp.itemTitle}>{item.title || item.pageId}</span>
            <span className={hp.badges}>
              <span className={`${hp.badge} ${hp.badgeWarn}`}>
                {STALE_REASON_LABELS[item.reason] ?? item.reason}
              </span>
              <span className={hp.badge}>{item.kbId}</span>
            </span>
          </div>
          <div className={hp.detail}>{item.detail}</div>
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
  );
}

function BaselineSection(props: {
  drift: HealthBaselineDriftDto | null;
  onOpenKb?: ((kbId: string) => void) | undefined;
}) {
  const { drift } = props;
  if (!drift) {
    return (
      <section className={hp.section} aria-label="工作区基线">
        <div className={hp.sectionHead}>
          <h3 className={hp.sectionTitle}>工作区基线</h3>
        </div>
        <div className={styles.empty}>当前未提供工作区基线探测结果。</div>
      </section>
    );
  }
  const changed = drift.state === "changed";
  return (
    <section className={hp.section} aria-label="工作区基线">
      <div className={hp.sectionHead}>
        <h3 className={hp.sectionTitle}>工作区基线</h3>
        <span
          className={`${hp.badge}${changed ? ` ${hp.badgeWarn}` : ""}`}
          data-health-baseline={drift.state}
        >
          {BASELINE_STATE_LABELS[drift.state] ?? drift.state}
        </span>
      </div>
      <div className={hp.baselineCard}>
        <div className={hp.detail}>{drift.detail}</div>
        {drift.workspaceName ? (
          <div className={hp.baselineMeta}>工作区：{drift.workspaceName}</div>
        ) : null}
        {drift.affectedPageIds.length > 0 ? (
          <div className={hp.baselinePages}>
            <span className={hp.statHint}>仍引用旧基线的页面</span>
            <span className={hp.badges}>
              {drift.affectedPageIds.map((id) => (
                <span key={id} className={styles.chip}>
                  {id}
                </span>
              ))}
            </span>
          </div>
        ) : null}
        {props.onOpenKb && drift.state !== "unchanged" ? (
          <div className={hp.itemFoot}>
            <span />
            <button
              type="button"
              className={chrome.smallButton}
              onClick={() => props.onOpenKb?.("project")}
            >
              查看项目知识库
            </button>
          </div>
        ) : null}
      </div>
    </section>
  );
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
