/**
 * 设置页面容器：生效配置受控编辑 + 本项目独立模型配置 + 知识治理反馈入口。
 * 职责：拉取/降级/只读提示与三张卡片编排；具体状态与校验在子卡片和 shared/settings 中。
 * 边界：不直接发请求；配置写入仅提交差异字段并携带 revision；反馈说明仅提交服务端哈希；不 import node:*。
 * 质量属性：FR-31、SEC-03、REL-05、RD-04、MNT-01。
 */
import type {
  FeedbackListDto,
  FeedbackRequestDto,
  FeedbackResultDto,
  ModelSwitchRequestDto,
  SettingsDto,
  SettingsPatchDto,
} from "../../shared/dto";
import type { MutationOutcome } from "../workbench-utils";
import styles from "../workbench.module.css";
import chrome from "./chrome.module.css";
import panel from "./console-panel.module.css";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import { FeedbackCard } from "./FeedbackCard";
import { Icon } from "./Icon";
import { ModelSwitchCard } from "./ModelSwitchCard";
import { SettingsConfigForm } from "./SettingsConfigForm";
import { SETTINGS_REASON_TEXT, restartRequiredText } from "./settings-panel-shared";

export interface SettingsPanelProps {
  idPrefix?: string;
  settings: SettingsDto | null;
  err: ErrorInfo | null;
  loading: boolean;
  onRetry: () => void;
  onSaveConfig: (patch: SettingsPatchDto) => Promise<MutationOutcome>;
  onSwitchModel: (input: ModelSwitchRequestDto) => Promise<MutationOutcome>;
  onSubmitFeedback: (input: FeedbackRequestDto) => Promise<MutationOutcome<FeedbackResultDto>>;
  feedbackHistory?: FeedbackListDto | null;
  feedbackHistoryErr?: ErrorInfo | null;
  feedbackHistoryLoading?: boolean;
  onRefreshFeedbackHistory?: () => void;
}

export function SettingsPanel(props: SettingsPanelProps) {
  const {
    idPrefix = "awiki",
    settings,
    err,
    loading,
    onRetry,
    onSaveConfig,
    onSwitchModel,
    onSubmitFeedback,
    feedbackHistory = null,
    feedbackHistoryErr = null,
    feedbackHistoryLoading = false,
    onRefreshFeedbackHistory,
  } = props;

  if (!settings) {
    return (
      <div
        className={styles.panel}
        id={`${idPrefix}-panel-settings`}
        role="tabpanel"
        tabIndex={-1}
        aria-labelledby={`${idPrefix}-tab-settings`}
        aria-busy={loading}
      >
        {err ? <ErrorBox err={err} onRetry={onRetry} /> : null}
        {loading ? <div className={styles.empty}>加载设置中…</div> : null}
        {!loading && !err ? <div className={styles.empty}>暂无设置数据。</div> : null}
      </div>
    );
  }

  const reasonText = SETTINGS_REASON_TEXT[settings.settingsReason] ?? settings.settingsReason;
  return (
    <div
      className={styles.panel}
      id={`${idPrefix}-panel-settings`}
      role="tabpanel"
      aria-labelledby={`${idPrefix}-tab-settings`}
      aria-busy={loading}
    >
      {err ? (
        <div className={panel.errorWrap}>
          <ErrorBox err={err} onRetry={onRetry} />
          <div className={styles.subtle}>以下为上次成功获取的设置，可能已过期。</div>
        </div>
      ) : null}

      {!settings.editable ? (
        <div className={panel.noticeWarn} role="status">
          配置当前只读{reasonText ? `：${reasonText}` : "。"}{" "}
          仍可查看生效配置、切换模型（若可用）与提交反馈。
        </div>
      ) : null}

      <div className={panel.introRow}>
        <div>
          <h3 className={panel.sectionTitle}>设置</h3>
          <p className={panel.sectionHint}>
            配置修改委派宿主 DSH settings 服务持久化并即时生效；模型选择仅保存到 Anic Wiki
            插件自有命名空间（不修改宿主默认模型），反馈复用知识治理引擎。
          </p>
        </div>
        <button type="button" className={chrome.button} onClick={onRetry} disabled={loading}>
          <Icon name="refresh" size={13} />
          <span>{loading ? "刷新中…" : "重新加载设置"}</span>
        </button>
      </div>

      {settings.restartRequired && settings.restartRequired.length > 0 ? (
        <div className={panel.notice} role="status">
          需重载插件后生效：{restartRequiredText(settings.restartRequired)}
          。重载前继续使用原布局/分支；切换形态前先执行 awiki_storage migrate。
        </div>
      ) : null}

      <SettingsConfigForm settings={settings} onSaveConfig={onSaveConfig} />
      <ModelSwitchCard
        settings={settings}
        onSwitchModel={onSwitchModel}
        onReloadSettings={onRetry}
        reloading={loading}
      />
      <FeedbackCard
        onSubmitFeedback={onSubmitFeedback}
        history={feedbackHistory}
        {...(feedbackHistoryErr ? { historyErr: feedbackHistoryErr } : {})}
        historyLoading={feedbackHistoryLoading}
        {...(onRefreshFeedbackHistory ? { onRefreshHistory: onRefreshFeedbackHistory } : {})}
      />
    </div>
  );
}
