/**
 * 健康巡检视图子区块：摘要卡、工作区基线、冲突/适用性缺失/过期候选清单（只读渲染）。
 * 边界：不请求数据、不提供写入操作；仅触发外部传入的只读跳转回调。
 * 质量属性：FR-36、FR-28、FR-30、SEC-06、RD-04。
 */
import styles from "../workbench.module.css";
import chrome from "./chrome.module.css";
import hp from "./health-panel.module.css";
import type {
  HealthBaselineDriftDto,
  HealthConflictDto,
  HealthMissingApplicabilityDto,
  HealthStaleDto,
} from "../../shared/dto";
import {
  HEALTH_BASELINE_LABELS as BASELINE_STATE_LABELS,
  HEALTH_CONFLICT_LABELS as CONFLICT_KIND_LABELS,
  HEALTH_STALE_LABELS as STALE_REASON_LABELS,
  PAGE_TYPE_LABELS,
} from "./kb-view-meta";

export function SummaryCard(props: {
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

export function PageAction(props: {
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

export function ConflictList(props: {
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

export function MissingList(props: {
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

export function StaleList(props: {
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

export function BaselineSection(props: {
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
