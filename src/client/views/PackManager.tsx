/**
 * 知识包管理卡片：只读列表 + 启用/停用/重新导入受控写 + 审计尾部展示。
 * 边界：不做配置直改、不展示本地路径；写操作统一走 POST /packs；旧 Host 缺接口时降级提示不阻塞状态页。
 * 质量属性：FR-59、SEC-06、REL-05、COMPAT-02。
 */
import styles from "../workbench.module.css";
import chrome from "./chrome.module.css";
import ops from "./ops.module.css";
import type { PackInfoDto, PacksDto } from "../../shared/ops-dto";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";

const STATUS_LABELS: Record<PackInfoDto["status"], string> = {
  ok: "正常",
  failed: "失败",
  disabled: "已停用",
  pending: "待导入",
};
const SOURCE_LABELS: Record<PackInfoDto["source"], string> = {
  "local-dir": "本地目录",
  git: "Git",
  "release-asset": "发布资产",
};
const ACTION_LABELS: Record<string, string> = {
  enable: "启用",
  disable: "停用",
  reimport: "重新导入",
};

export interface PackManagerProps {
  idPrefix?: string;
  packs: PacksDto | null;
  err: ErrorInfo | null;
  loading: boolean;
  busyKey?: string | null;
  onRetry: () => void;
  onAction: (action: "enable" | "disable" | "reimport", packId: string) => void;
}

export function PackManager(props: PackManagerProps) {
  const { idPrefix = "awiki", packs, err, loading, busyKey = null, onRetry, onAction } = props;
  return (
    <section className={ops.section} aria-label="知识包管理" data-packs-panel="1">
      <div className={ops.sectionHead}>
        <h3 className={ops.sectionTitle}>知识包管理</h3>
        <div className={ops.actions}>
          <button type="button" className={chrome.button} onClick={onRetry} disabled={loading}>
            {loading ? "加载中…" : "刷新知识包"}
          </button>
        </div>
      </div>
      <div className={ops.note}>
        启停与重新导入写入插件数据目录的覆盖状态与审计记录，不改写宿主配置；停用会从证据索引移除该包文档。
      </div>
      {err ? <ErrorBox err={err} onRetry={onRetry} /> : null}
      {packs && packs.degraded.length > 0 ? (
        <div className={styles.banner}>知识包降级：{packs.degraded.join("、")}</div>
      ) : null}
      {!packs && loading ? <div className={styles.empty}>加载知识包…</div> : null}
      {!packs && !loading && !err ? <div className={styles.empty}>暂无知识包信息。</div> : null}
      {packs && packs.packs.length === 0 ? (
        <div className={styles.empty}>未配置外部知识包。</div>
      ) : null}
      {packs && packs.packs.length > 0 ? (
        <ul className={styles.list}>
          {packs.packs.map((pack) => {
            const enabledBusy = busyKey !== null;
            return (
              <li key={pack.id} className={ops.row} data-pack-id={pack.id}>
                <div className={ops.rowHead}>
                  <span className={styles.mono}>
                    {pack.id}
                    {pack.version ? ` @ ${pack.version}` : ""}
                  </span>
                  <span className={ops.actions}>
                    <span className={styles.badge}>{SOURCE_LABELS[pack.source]}</span>
                    {pack.overridden ? <span className={styles.badge}>配置覆盖</span> : null}
                    <span
                      className={`${styles.badge}${pack.status === "ok" ? ` ${styles.status_committed}` : pack.status === "failed" ? ` ${styles.status_denied}` : ""}`}
                    >
                      {STATUS_LABELS[pack.status]}
                    </span>
                  </span>
                </div>
                <div className={ops.meta}>
                  启用 {pack.enabled ? "是" : "否"}（配置 {pack.configuredEnabled ? "启用" : "停用"}
                  ） · 条目 {pack.entries} · 导入 {pack.imported} / 替换 {pack.replaced} / 未变{" "}
                  {pack.unchanged} / 失败 {pack.failed}
                </div>
                {pack.reason ? <div className={ops.meta}>原因：{pack.reason}</div> : null}
                <div className={ops.actions}>
                  {pack.enabled ? (
                    <>
                      <button
                        type="button"
                        className={chrome.button}
                        disabled={enabledBusy}
                        onClick={() => onAction("reimport", pack.id)}
                        aria-label={`重新导入知识包 ${pack.id}`}
                      >
                        {busyKey === `reimport:${pack.id}` ? "导入中…" : "重新导入"}
                      </button>
                      <button
                        type="button"
                        className={chrome.button}
                        disabled={enabledBusy}
                        onClick={() => onAction("disable", pack.id)}
                        aria-label={`停用知识包 ${pack.id}`}
                      >
                        {busyKey === `disable:${pack.id}` ? "停用中…" : "停用"}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className={chrome.button}
                      disabled={enabledBusy}
                      onClick={() => onAction("enable", pack.id)}
                      aria-label={`启用知识包 ${pack.id}`}
                    >
                      {busyKey === `enable:${pack.id}` ? "启用中…" : "启用"}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      ) : null}
      {packs && packs.audit.length > 0 ? (
        <details className={styles.details} data-packs-audit="1">
          <summary id={`${idPrefix}-packs-audit`}>最近操作审计（{packs.audit.length}）</summary>
          <ul className={styles.list}>
            {packs.audit.map((entry, idx) => (
              <li key={`${entry.ts}-${idx}`} className={ops.meta}>
                {entry.ts} · {ACTION_LABELS[entry.action] ?? entry.action} {entry.packId} ·{" "}
                {entry.ok ? "成功" : "失败"}
                {entry.detail ? ` · ${entry.detail}` : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </section>
  );
}
