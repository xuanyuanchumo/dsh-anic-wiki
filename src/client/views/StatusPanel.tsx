/**
 * 状态视图：插件版本、宿主版本、证据库、Wiki/提案、工具注册、能力探测、降级与观测。
 * 边界：只渲染 StatusDto；不发起请求；错误时保留旧数据并同时显示错误框（stale 友好）。
 * 质量属性：FR-28、REL-05、MNT-01。
 */
import styles from "../workbench.module.css";
import type { StatusDto } from "../../shared/dto";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";

export interface StatusPanelProps {
  idPrefix?: string;
  status: StatusDto | null;
  err: ErrorInfo | null;
  loading: boolean;
  updatedAt?: string | null;
  onRetry: () => void;
}

function healthWarnings(status: StatusDto): string[] {
  const warnings: string[] = [];
  if (status.host.degraded.length > 0)
    warnings.push(`宿主降级：${status.host.degraded.join("、")}`);
  if (status.tools.failed > 0) warnings.push(`工具注册失败 ${status.tools.failed} 个`);
  if (!status.ui.enabled) warnings.push(`只读 UI 未启用：${status.ui.reason || "unknown"}`);
  if (status.evidence.backend === "memory") warnings.push("证据索引运行在内存回退模式");
  if (status.evidence.backend === "unavailable") warnings.push("证据索引不可用");
  if (status.compilation.vault === "memory") warnings.push("Wiki Vault 运行在内存回退模式");
  if (status.compilation.vault === "unavailable") warnings.push("Wiki Vault 不可用");
  return warnings;
}

export function StatusPanel(props: StatusPanelProps) {
  const { idPrefix = "awiki", status, err, loading, updatedAt, onRetry } = props;
  const warnings = status ? healthWarnings(status) : [];
  return (
    <div
      className={styles.panel}
      id={`${idPrefix}-panel-status`}
      role="tabpanel"
      aria-labelledby={`${idPrefix}-tab-status`}
      aria-busy={loading}
    >
      {err ? <ErrorBox err={err} onRetry={onRetry} /> : null}
      {err && status ? (
        <div className={styles.subtle}>以下为上次成功获取的状态，可能已过期。</div>
      ) : null}
      {!status && loading ? <div className={styles.empty}>加载状态中…</div> : null}
      {!status && !loading && !err ? <div className={styles.empty}>暂无状态数据。</div> : null}
      {status ? (
        <>
          {warnings.map((w) => (
            <div key={w} className={styles.banner}>
              {w}
            </div>
          ))}
          <div className={styles.grid}>
            <div className={styles.card}>
              <div className={styles.cardLabel}>版本</div>
              <div className={styles.cardValue}>{status.version}</div>
              <div className={styles.subtle}>宿主 {status.host.version}</div>
            </div>
            <div className={styles.card}>
              <div className={styles.cardLabel}>证据库</div>
              <div className={styles.cardValue}>
                {status.evidence.backend} · {status.evidence.documents} 文档 /{" "}
                {status.evidence.chunks} 片段
              </div>
            </div>
            <div className={styles.card}>
              <div className={styles.cardLabel}>Wiki 与提案</div>
              <div className={styles.cardValue}>
                {status.compilation.vault} · {status.compilation.pages} 页面 /{" "}
                {status.compilation.proposalsPending} 待审
              </div>
            </div>
            <div className={styles.card}>
              <div className={styles.cardLabel}>工具注册</div>
              <div className={styles.cardValue}>
                {status.tools.registered} 已注册
                {status.tools.failed > 0 ? ` / ${status.tools.failed} 失败` : ""}
              </div>
            </div>
            <div className={styles.card}>
              <div className={styles.cardLabel}>宿主能力</div>
              <div className={styles.cardValue}>
                {status.host.caps.available}/{status.host.caps.total}
                {status.host.caps.missing.length
                  ? `（缺 ${status.host.caps.missing.join(",")}）`
                  : ""}
              </div>
            </div>
            <div className={styles.card}>
              <div className={styles.cardLabel}>宿主降级</div>
              <div className={styles.cardValue}>
                {status.host.degraded.length ? status.host.degraded.join("、") : "无"}
              </div>
            </div>
            <div className={styles.card}>
              <div className={styles.cardLabel}>最近召回</div>
              <div className={styles.cardValue}>
                {status.lastRecall
                  ? `${status.lastRecall.route} · ${status.lastRecall.tokens.total}tk · ${status.lastRecall.latencyMs}ms`
                  : "暂无"}
              </div>
            </div>
            <div className={styles.card}>
              <div className={styles.cardLabel}>只读 UI</div>
              <div className={styles.cardValue}>
                {status.ui.enabled ? "已启用" : `未启用（${status.ui.reason}）`}
              </div>
            </div>
            <div className={styles.card}>
              <div className={styles.cardLabel}>可观测性</div>
              <div className={styles.cardValue}>
                {status.observability.enabled
                  ? `开启 · 留存 ${status.observability.retentionDays} 天`
                  : "关闭（零本地持久化）"}
              </div>
            </div>
            {updatedAt ? (
              <div className={styles.card}>
                <div className={styles.cardLabel}>状态更新于</div>
                <div className={styles.cardValue}>{updatedAt}</div>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
