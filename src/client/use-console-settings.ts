/**
 * 设置页数据与受控写 Hook：读取设置快照、保存配置、切换默认模型、提交治理反馈。
 * 职责：同源 GET /settings 与受控 POST /config /model /feedback 的取消、错误归一、成功读回更新；不渲染 UI。
 * 边界：不直接拼装写请求字段（由 shared/settings 校验）；不持久化任何本地副本；不 import node:*。
 * 失败模式：错误归一为 {code, fix}；写失败保留旧快照并可重试；卸载/切换终止在途读请求。
 * 质量属性：FR-31、SEC-06、REL-05、MNT-01。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { UiApi } from "./api";
import type {
  FeedbackListDto,
  FeedbackRequestDto,
  FeedbackResultDto,
  ModelSwitchRequestDto,
  SettingsDto,
  SettingsPatchDto,
} from "../shared/dto";
import type { ErrorInfo } from "./views/ErrorBox";
import type { WorkbenchTabId } from "./views/WorkbenchChrome";
import { cancelController, isAbort, toErrorInfo, type MutationOutcome } from "./workbench-utils";

export interface UseConsoleSettingsOptions {
  api: UiApi;
  aliveRef: { current: boolean };
  tab: WorkbenchTabId;
  /** 配置保存成功后刷新状态摘要（不阻塞保存结果）。 */
  onConfigSaved: () => void;
}

export function useConsoleSettings(opts: UseConsoleSettingsOptions) {
  const { api, aliveRef, tab, onConfigSaved } = opts;
  const [settingsData, setSettingsData] = useState<SettingsDto | null>(null);
  const [settingsErr, setSettingsErr] = useState<ErrorInfo | null>(null);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const settingsAbort = useRef<AbortController | null>(null);
  /** 写成功后递增：作废更早发起的读取，防止旧快照/旧错误覆盖新状态。 */
  const settingsEpoch = useRef(0);
  const [feedbackHistory, setFeedbackHistory] = useState<FeedbackListDto | null>(null);
  const [feedbackHistoryErr, setFeedbackHistoryErr] = useState<ErrorInfo | null>(null);
  const [feedbackHistoryLoading, setFeedbackHistoryLoading] = useState(false);
  const feedbackAbort = useRef<AbortController | null>(null);
  const feedbackEpoch = useRef(0);

  const loadSettings = useCallback(async () => {
    cancelController(settingsAbort);
    const ac = new AbortController();
    settingsAbort.current = ac;
    const epoch = settingsEpoch.current;
    setSettingsLoading(true);
    try {
      const dto = await api.settings(ac.signal);
      if (ac.signal.aborted || !aliveRef.current || epoch !== settingsEpoch.current) return;
      setSettingsData(dto);
      setSettingsErr(null);
    } catch (err) {
      if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
      if (epoch !== settingsEpoch.current) return;
      setSettingsErr(toErrorInfo(err));
    } finally {
      if (settingsAbort.current === ac) {
        settingsAbort.current = null;
        if (aliveRef.current) setSettingsLoading(false);
      }
    }
  }, [api, aliveRef]);

  const loadFeedbackHistory = useCallback(async () => {
    cancelController(feedbackAbort);
    const ac = new AbortController();
    feedbackAbort.current = ac;
    const epoch = feedbackEpoch.current;
    setFeedbackHistoryLoading(true);
    try {
      const dto = await api.feedbackHistory(20, ac.signal);
      if (ac.signal.aborted || !aliveRef.current || epoch !== feedbackEpoch.current) return;
      setFeedbackHistory(dto);
      setFeedbackHistoryErr(null);
    } catch (err) {
      if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
      if (epoch !== feedbackEpoch.current) return;
      setFeedbackHistoryErr(toErrorInfo(err));
    } finally {
      if (feedbackAbort.current === ac) {
        feedbackAbort.current = null;
        if (aliveRef.current) setFeedbackHistoryLoading(false);
      }
    }
  }, [api, aliveRef]);

  // 懒加载：首次切到设置页且设置快照就绪（或失败）后读取一次反馈历史；失败不自动重试
  useEffect(() => {
    if (
      tab === "settings" &&
      !settingsLoading &&
      (settingsData !== null || settingsErr !== null) &&
      feedbackHistory === null &&
      !feedbackHistoryLoading &&
      !feedbackHistoryErr
    ) {
      void loadFeedbackHistory();
    }
  }, [
    tab,
    settingsLoading,
    settingsData,
    settingsErr,
    feedbackHistory,
    feedbackHistoryLoading,
    feedbackHistoryErr,
    loadFeedbackHistory,
  ]);

  // 懒加载：首次切到设置页且无数据、无在途请求、无错误时读取快照
  useEffect(() => {
    if (tab === "settings" && settingsData === null && !settingsLoading && !settingsErr) {
      void loadSettings();
    }
  }, [tab, settingsData, settingsLoading, settingsErr, loadSettings]);

  const saveConfig = useCallback(
    async (patch: SettingsPatchDto): Promise<MutationOutcome> => {
      const current = settingsData;
      if (!current) {
        return {
          ok: false,
          err: { code: "AW_STORE_UNAVAILABLE", text: "设置尚未加载", fix: "点击刷新后重试" },
        };
      }
      if (!current.editable || typeof current.revision !== "number") {
        return {
          ok: false,
          err: {
            code: "AW_SETTINGS_READONLY",
            text: "当前配置不可写",
            fix: "确认 DSH 设置服务可用且插件命名空间可写",
          },
        };
      }
      try {
        const next = await api.updateConfig(current.revision, patch);
        if (aliveRef.current) {
          settingsEpoch.current += 1;
          cancelController(settingsAbort);
          setSettingsLoading(false);
          setSettingsData(next);
          setSettingsErr(null);
          onConfigSaved();
        }
        return { ok: true, value: undefined };
      } catch (err) {
        return { ok: false, err: toErrorInfo(err) };
      }
    },
    [api, aliveRef, settingsData, onConfigSaved],
  );

  const switchModel = useCallback(
    async (input: ModelSwitchRequestDto): Promise<MutationOutcome> => {
      try {
        const res = await api.switchModel(input);
        if (aliveRef.current) {
          settingsEpoch.current += 1;
          cancelController(settingsAbort);
          setSettingsLoading(false);
          setSettingsData((prev) =>
            prev
              ? {
                  ...prev,
                  ...(typeof res.revision === "number" ? { revision: res.revision } : {}),
                  model: {
                    ...prev.model,
                    current: res.current,
                    ...(res.source ? { source: res.source } : {}),
                    ...(res.hostCurrent !== undefined ? { hostCurrent: res.hostCurrent } : {}),
                    ...(res.config ? { config: res.config } : {}),
                  },
                  ...(res.config ? { config: { ...prev.config, model: res.config } } : {}),
                }
              : prev,
          );
        }
        return { ok: true, value: undefined };
      } catch (err) {
        return { ok: false, err: toErrorInfo(err) };
      }
    },
    [api, aliveRef],
  );

  const submitFeedback = useCallback(
    async (input: FeedbackRequestDto): Promise<MutationOutcome<FeedbackResultDto>> => {
      try {
        const res = await api.feedback(input);
        if (aliveRef.current) {
          feedbackEpoch.current += 1;
          cancelController(feedbackAbort);
          setFeedbackHistoryLoading(false);
          setFeedbackHistory((prev) => ({
            items: [res, ...(prev?.items ?? [])].slice(0, 20),
          }));
          setFeedbackHistoryErr(null);
        }
        return { ok: true, value: res };
      } catch (err) {
        return { ok: false, err: toErrorInfo(err) };
      }
    },
    [api, aliveRef],
  );

  const cancelSettings = useCallback(() => {
    cancelController(settingsAbort);
    cancelController(feedbackAbort);
  }, []);

  return {
    settingsData,
    settingsErr,
    settingsLoading,
    loadSettings,
    retrySettings: () => void loadSettings(),
    saveConfig,
    switchModel,
    submitFeedback,
    feedbackHistory,
    feedbackHistoryErr,
    feedbackHistoryLoading,
    loadFeedbackHistory,
    retryFeedbackHistory: () => void loadFeedbackHistory(),
    cancelSettings,
  };
}
