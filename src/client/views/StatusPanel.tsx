/**
 * 状态视图：插件版本、宿主版本、证据库、Wiki/提案、工具注册、能力探测、降级与观测。
 * 边界：只渲染 StatusDto；不发起请求；错误时保留旧数据并同时显示错误框（stale 友好）。
 * 质量属性：FR-28、REL-05、MNT-01。
 */
import styles from "../workbench.module.css";
import panel from "./console-panel.module.css";
import kbStyles from "./status-panel.module.css";
import type { StatusDto } from "../../shared/dto";
import type { PacksDto } from "../../shared/ops-dto";
import type {
  MaintenanceAction,
  MaintenanceDto,
  MaintenanceRunDto,
} from "../../shared/maintenance-dto";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import { PackManager } from "./PackManager";
import { KnowledgeBasesSection } from "./KnowledgeBasesSection";
import { MaintenancePanel } from "./MaintenancePanel";
import { restartRequiredText, SYNC_MODE_TEXT, SYNC_STATUS_TEXT } from "./settings-panel-shared";

export interface StatusPanelProps {
  idPrefix?: string;
  status: StatusDto | null;
  err: ErrorInfo | null;
  loading: boolean;
  updatedAt?: string | null;
  onRetry: () => void;
  /** 从知识库卡片直达检索页并带入该知识库范围。 */
  onSearchKb?: (kbId: string) => void;
  /** 从知识库卡片打开独立知识库页。 */
  onOpenKb?: (kbId: string) => void;
  /** 知识包管理（受控写 + 审计）状态与回调；旧 Host 缺接口时仅卡片内降级。 */
  packs?: PacksDto | null;
  packsErr?: ErrorInfo | null;
  packsLoading?: boolean;
  packBusy?: string | null;
  onRetryPacks?: () => void;
  onPackAction?: (action: "enable" | "disable" | "reimport", packId: string) => void;
  /** 存储维护操作台（FR-61）：受控执行重建/提交/同步/备份并展示维护审计。 */
  maintenance?: MaintenanceDto | null;
  maintenanceErr?: ErrorInfo | null;
  maintenanceLoading?: boolean;
  maintenanceBusy?: MaintenanceAction | null;
  maintenanceResult?: MaintenanceRunDto | null;
  onRetryMaintenance?: () => void;
  onMaintenanceAction?: (action: MaintenanceAction) => void;
}

function remoteSummary(storage: NonNullable<StatusDto["storage"]>): string {
  const remote = storage.remote;
  if (!remote) {
    const git = storage.git;
    if (!git) return "未启用";
    if (git.readOnly) return "只读降级";
    if (!git.initialized) return "未初始化";
    const mode = SYNC_MODE_TEXT[git.syncMode] ?? git.syncMode;
    return `已启用（${mode}）`;
  }
  if (!remote.enabled) return "未启用";
  if (!remote.urlConfigured) return "未配置地址";
  if (remote.active) {
    return `已启用（${SYNC_MODE_TEXT[remote.syncMode] ?? remote.syncMode}）`;
  }
  if (storage.mode === "local") return "需切 Git 模式并重载";
  if (storage.git?.readOnly) return "仓库只读降级";
  if (storage.git && !storage.git.initialized) return "仓库未初始化";
  return "待生效";
}

function lastSyncSummary(storage: NonNullable<StatusDto["storage"]>): string | null {
  const sync = storage.git?.lastSync;
  if (!sync) return null;
  let text = SYNC_STATUS_TEXT[sync.status] ?? sync.status;
  if (sync.code) text += ` · ${sync.code}`;
  else if (sync.reason) text += ` · ${sync.reason}`;
  if (sync.ahead || sync.behind) {
    text += ` · 领先 ${sync.ahead ?? 0}/落后 ${sync.behind ?? 0}`;
  }
  if (sync.conflictCount && sync.conflictCount > 0) text += ` · 冲突文件 ${sync.conflictCount} 个`;
  if (sync.attempts && sync.attempts > 1) text += ` · 尝试 ${sync.attempts} 次`;
  return text;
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
  const {
    idPrefix = "awiki",
    status,
    err,
    loading,
    updatedAt,
    onRetry,
    onSearchKb,
    onOpenKb,
    packs = null,
    packsErr = null,
    packsLoading = false,
    packBusy = null,
    onRetryPacks,
    onPackAction,
    maintenance = null,
    maintenanceErr = null,
    maintenanceLoading = false,
    maintenanceBusy = null,
    maintenanceResult = null,
    onRetryMaintenance,
    onMaintenanceAction,
  } = props;
  const warnings = status ? healthWarnings(status) : [];
  return (
    <div
      className={styles.panel}
      id={`${idPrefix}-panel-status`}
      role="tabpanel"
      tabIndex={-1}
      aria-labelledby={`${idPrefix}-tab-status`}
      aria-busy={loading}
    >
      {err ? <ErrorBox err={err} onRetry={onRetry} /> : null}
      {err && status ? (
        <div className={styles.subtle}>以下为上次成功获取的状态，可能已过期。</div>
      ) : null}
      {!status && loading ? <div className={styles.empty}>加载状态中…</div> : null}
      {!status && !loading && !err ? <div className={styles.empty}>暂无状态数据。</div> : null}
      {status?.storage ? (
        <section className={kbStyles.kbSection} aria-label="存储与知识包">
          <div className={kbStyles.sectionHead}>
            <h3 className={kbStyles.sectionTitle}>存储与知识包</h3>
            <span className={styles.subtle}>
              {status.storage.mode === "git" ? "本地 git" : "本地目录"} · 快照策略{" "}
              {status.storage.snapshotPolicy}
            </span>
          </div>
          <div className={kbStyles.kbConfigBar} data-storage-mode={status.storage.mode}>
            <span>
              {status.storage.remote ? "远端" : "git"}：
              <strong
                data-storage-remote={
                  status.storage.remote
                    ? status.storage.remote.active
                      ? "active"
                      : status.storage.remote.enabled
                        ? "inactive"
                        : "disabled"
                    : undefined
                }
              >
                {remoteSummary(status.storage)}
              </strong>
            </span>
            {status.storage.vectorCache ? (
              <>
                <span className={kbStyles.kbConfigDivider} aria-hidden="true">
                  /
                </span>
                <span>
                  向量缓存：
                  <strong>{status.storage.vectorCache.entries} 条</strong>
                </span>
              </>
            ) : null}
          </div>
          {lastSyncSummary(status.storage) ? (
            <div className={styles.subtle} data-storage-last-sync>
              最近同步：{lastSyncSummary(status.storage)}
            </div>
          ) : null}
          {status.storage.restartRequired && status.storage.restartRequired.length > 0 ? (
            <div className={panel.notice} role="status">
              待重载生效：{restartRequiredText(status.storage.restartRequired)}
              。重载前继续使用原布局/分支。
            </div>
          ) : null}
          {status.storage.packs.length === 0 ? (
            <div className={styles.subtle}>
              {(status.storage.configuredPacks ?? 0) > 0
                ? "已配置外部知识包，当前均停用或待导入（见下方知识包管理）。"
                : "未配置外部知识包。"}
            </div>
          ) : (
            <div className={kbStyles.kbFlags}>
              {status.storage.packs.map((pack) => (
                <span
                  key={pack.id}
                  className={`${kbStyles.kbFlag}${pack.ok ? "" : ` ${kbStyles.kbFlagPrimary}`}`}
                  data-pack-id={pack.id}
                  data-pack-ok={pack.ok ? "1" : "0"}
                >
                  {pack.id}
                  {pack.version ? ` ${pack.version}` : ""} ·{" "}
                  {pack.ok ? `正常 ${pack.entries} 篇` : `失败（${pack.reason ?? "未知"}）`}
                </span>
              ))}
            </div>
          )}
        </section>
      ) : null}
      {onRetryMaintenance &&
      onMaintenanceAction &&
      (status?.storage !== undefined ||
        maintenance !== null ||
        maintenanceErr !== null ||
        maintenanceLoading) ? (
        <MaintenancePanel
          idPrefix={idPrefix}
          maintenance={maintenance}
          err={maintenanceErr}
          loading={maintenanceLoading}
          busy={maintenanceBusy}
          result={maintenanceResult}
          onRetry={onRetryMaintenance}
          onAction={onMaintenanceAction}
        />
      ) : null}
      {status?.storage &&
      (status.storage.configuredPacks ?? status.storage.packs.length) > 0 &&
      onRetryPacks &&
      onPackAction ? (
        <PackManager
          idPrefix={idPrefix}
          packs={packs}
          err={packsErr}
          loading={packsLoading}
          busyKey={packBusy}
          onRetry={onRetryPacks}
          onAction={onPackAction}
        />
      ) : null}
      <KnowledgeBasesSection status={status} onSearchKb={onSearchKb} onOpenKb={onOpenKb} />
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
              {status.host.assumed && status.host.assumed.length > 0 ? (
                <div className={styles.subtle}>含声明性假设：{status.host.assumed.join(",")}</div>
              ) : null}
            </div>
            {status.wiring ? (
              <div
                className={styles.card}
                data-wiring-status={
                  status.wiring.recallWired && status.wiring.captureWired ? "wired" : "pending"
                }
              >
                <div className={styles.cardLabel}>事件接线</div>
                <div className={styles.cardValue}>
                  召回{" "}
                  {status.wiring.recallWired
                    ? `已接线（${status.wiring.preStepSeen} 次）`
                    : "待验证"}
                </div>
                <div className={styles.subtle}>
                  捕获 {status.wiring.captureWired ? "已接线" : "待验证"}
                  {status.wiring.preStepSeen > 0 && !status.wiring.captureWired
                    ? " · 已见步骤派发，未见会话事件"
                    : ""}
                </div>
              </div>
            ) : null}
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
