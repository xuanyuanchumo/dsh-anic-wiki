/**
 * 存储维护操作台（FR-61）：状态页受控执行重建索引/提交 Git/同步远端/导出备份，并展示结果与维护审计。
 * 边界：仅调用同源 /maintenance 接口；按 Host 能力禁用不可用动作；不展示绝对路径/远端地址/凭据。
 * 失败模式：旧 Host 缺接口（404）时显示降级说明；操作失败保留结果与审计并可刷新重试。
 * 质量属性：FR-61、SEC-06、REL-05、COMPAT-02。
 */
import styles from "../workbench.module.css";
import chrome from "./chrome.module.css";
import ops from "./ops.module.css";
import {
  MAINTENANCE_ACTIONS,
  MAINTENANCE_ACTION_LABELS,
  type MaintenanceAction,
  type MaintenanceDto,
  type MaintenanceRunDto,
} from "../../shared/maintenance-dto";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";

const BUSY_LABELS: Readonly<Record<MaintenanceAction, string>> = {
  rebuild: "重建索引中…",
  commit: "提交中…",
  sync: "同步中…",
  backup: "导出备份中…",
};

export interface MaintenancePanelProps {
  idPrefix?: string;
  maintenance: MaintenanceDto | null;
  err: ErrorInfo | null;
  loading: boolean;
  busy?: MaintenanceAction | null;
  result?: MaintenanceRunDto | null;
  onRetry: () => void;
  onAction: (action: MaintenanceAction) => void;
}

export function MaintenancePanel(props: MaintenancePanelProps) {
  const {
    idPrefix = "awiki",
    maintenance,
    err,
    loading,
    busy = null,
    result = null,
    onRetry,
    onAction,
  } = props;
  const mode = maintenance?.mode ?? null;
  const visibleActions = MAINTENANCE_ACTIONS.filter(
    (action) =>
      action === "rebuild" ||
      action === "backup" ||
      (mode === "git" && (action === "commit" || action === "sync")),
  );
  const legacyHost = err?.code === "AW_NOT_FOUND";
  return (
    <section
      className={ops.section}
      aria-label="存储维护"
      aria-busy={loading || busy !== null}
      data-maintenance-panel="1"
      data-maintenance-mode={mode ?? ""}
    >
      <div className={ops.sectionHead}>
        <h3 className={ops.sectionTitle}>存储维护</h3>
        <div className={ops.actions}>
          {mode ? (
            <span className={styles.subtle}>{mode === "git" ? "Git 模式" : "本地目录模式"}</span>
          ) : null}
          <button
            type="button"
            className={chrome.button}
            onClick={onRetry}
            disabled={loading || busy !== null}
          >
            {loading ? "加载中…" : "刷新维护状态"}
          </button>
        </div>
      </div>
      <div className={ops.note}>
        重建索引仅刷新证据索引；提交与同步仅在 Git 模式且远端激活时可用；导出备份写入数据根 backups
        目录。操作串行执行并记录维护审计。
      </div>
      {legacyHost ? (
        <div className={ops.meta}>
          当前 Host 未提供存储维护接口（旧版本降级）；可改用 awiki_storage 工具完成维护。
        </div>
      ) : err ? (
        <ErrorBox err={err} onRetry={onRetry} />
      ) : null}
      {!maintenance && loading ? <div className={styles.empty}>加载存储维护能力…</div> : null}
      {maintenance ? (
        <>
          <div className={ops.actions} role="group" aria-label="存储维护操作">
            {visibleActions.map((action) => {
              const disabled =
                busy !== null || loading || maintenance.capabilities[action] !== true;
              return (
                <button
                  key={action}
                  type="button"
                  className={chrome.button}
                  disabled={disabled}
                  onClick={() => onAction(action)}
                  aria-label={`${MAINTENANCE_ACTION_LABELS[action]}`}
                >
                  {busy === action ? BUSY_LABELS[action] : MAINTENANCE_ACTION_LABELS[action]}
                </button>
              );
            })}
          </div>
          {mode === "git" && !maintenance.capabilities.commit ? (
            <div className={ops.meta}>提交不可用：仓库只读或尚未初始化。</div>
          ) : null}
          {mode === "git" && !maintenance.capabilities.sync ? (
            <div className={ops.meta}>同步不可用：需启用远端地址并切换 Git 模式重载。</div>
          ) : null}
          {result ? (
            <div
              className={result.ok ? ops.resultOk : ops.resultFail}
              role="status"
              data-maintenance-result={result.action}
              data-maintenance-ok={result.ok ? "1" : "0"}
            >
              <strong>
                {MAINTENANCE_ACTION_LABELS[result.action]}
                {result.ok ? "完成" : "未成功"}
              </strong>
              <span>{result.detail}</span>
              <span className={ops.meta}>
                {result.ts} · {result.durationMs}ms
                {result.code ? ` · ${result.code}` : ""}
              </span>
            </div>
          ) : null}
          {maintenance.degraded.length > 0 ? (
            <div className={styles.banner}>存储降级：{maintenance.degraded.join("、")}</div>
          ) : null}
          {maintenance.audit.length > 0 ? (
            <details className={styles.details} data-maintenance-audit="1">
              <summary id={`${idPrefix}-maintenance-audit`}>
                最近维护记录（{maintenance.audit.length}）
              </summary>
              <ul className={styles.list}>
                {maintenance.audit.map((entry, idx) => (
                  <li key={`${entry.ts}-${idx}`} className={ops.meta}>
                    {entry.ts} · {MAINTENANCE_ACTION_LABELS[entry.action]} ·{" "}
                    {entry.ok ? "成功" : `失败${entry.code ? `（${entry.code}）` : ""}`} ·{" "}
                    {entry.detail}
                  </li>
                ))}
              </ul>
            </details>
          ) : !loading ? (
            <div className={styles.subtle}>暂无维护记录。</div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
