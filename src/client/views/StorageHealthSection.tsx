/**
 * 健康巡检存储体检区：只读展示快照缺失/失效、知识包漂移与 git 仓库候选。
 * 边界：仅渲染 HealthOverviewDto.storage；不提供修复/删除/迁移按钮。
 * 质量属性：FR-49、FR-50、SEC-06、RD-04。
 */
import styles from "../workbench.module.css";
import hp from "./health-panel.module.css";
import type { StorageHealthDto } from "../../shared/dto";

export function StorageHealthSection(props: { storage: StorageHealthDto }) {
  const { storage } = props;
  const rows: Array<{ key: string; title: string; badge: string; detail: string; warn: boolean }> =
    [
      ...storage.snapshotIssues.map((item) => ({
        key: `snap:${item.docId}:${item.kind}`,
        title: item.title || item.docId,
        badge: item.kind === "missing" ? "快照缺失" : "快照失效",
        detail: item.detail,
        warn: true,
      })),
      ...storage.packDrift.map((item) => ({
        key: `pack:${item.packId}:${item.kind}`,
        title: `${item.packId}${item.version ? ` ${item.version}` : ""}`,
        badge: "知识包漂移",
        detail: item.detail,
        warn: true,
      })),
    ];
  if (storage.repo) {
    const repo = storage.repo;
    const warn = repo.diverged || repo.dirty || repo.readOnly;
    rows.push({
      key: "repo",
      title: `git 仓库${repo.branch ? `（${repo.branch}）` : ""}`,
      badge: repo.diverged
        ? "仓库分叉候选"
        : repo.dirty
          ? "未提交改动"
          : repo.readOnly
            ? "只读降级"
            : "仓库状态",
      detail: repo.detail,
      warn,
    });
  }
  const warnings = rows.filter((row) => row.warn).length;
  return (
    <section className={hp.section} aria-label="存储体检" data-health-storage={storage.mode}>
      <div className={hp.sectionHead}>
        <h3 className={hp.sectionTitle}>存储体检</h3>
        <span className={styles.subtle}>
          {storage.mode === "git" ? "本地 git" : "本地目录"} · 快照策略 {storage.snapshotPolicy} ·{" "}
          {warnings > 0 ? `${warnings} 项候选待复核` : "未发现异常"}
        </span>
      </div>
      {rows.length === 0 ? (
        <div className={styles.empty}>未发现快照缺失、知识包漂移或仓库分叉候选。</div>
      ) : (
        <ul className={hp.list} aria-label="存储体检候选清单">
          {rows.map((row) => (
            <li key={row.key} className={hp.item}>
              <div className={hp.itemHead}>
                <span className={hp.itemTitle}>{row.title}</span>
                <span className={hp.badges}>
                  <span className={`${hp.badge}${row.warn ? ` ${hp.badgeWarn}` : ""}`}>
                    {row.badge}
                  </span>
                </span>
              </div>
              <div className={hp.detail}>{row.detail}</div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
