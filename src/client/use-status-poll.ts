/**
 * 工作台状态读取与周期刷新 Hook：GET /status、后台合并刷新、可见性暂停、卸载中止。
 * 职责：状态快照/错误/加载态/更新时间、轮询定时器与 visibilitychange；不渲染 UI。
 * 边界：不 import node:*；不直接访问存储；可注入 UiApi 供测试。
 * 失败模式：错误归一为 {code, fix} 并保留上次成功状态；卸载/切换终止在途请求不再 setState。
 * 质量属性：FR-28、REL-05、PERF-03、MNT-01。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { UiApi } from "./api";
import type { StatusDto } from "../shared/dto";
import type { ErrorInfo } from "./views/ErrorBox";
import { cancelController, clockNow, isAbort, toErrorInfo } from "./workbench-utils";

export interface UseStatusPollOptions {
  api: UiApi;
  aliveRef: { current: boolean };
  refreshMs: number;
}

export function useStatusPoll(opts: UseStatusPollOptions) {
  const { api, aliveRef, refreshMs } = opts;
  const [status, setStatus] = useState<StatusDto | null>(null);
  const [statusErr, setStatusErr] = useState<ErrorInfo | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusUpdatedAt, setStatusUpdatedAt] = useState<string | null>(null);
  const statusAbort = useRef<AbortController | null>(null);
  const statusInFlight = useRef(false);

  const loadStatus = useCallback(
    async (showLoading = true) => {
      if (!showLoading && statusInFlight.current) return;
      cancelController(statusAbort);
      const ac = new AbortController();
      statusAbort.current = ac;
      statusInFlight.current = true;
      if (showLoading) setStatusLoading(true);
      try {
        const dto = await api.status(ac.signal);
        if (ac.signal.aborted || !aliveRef.current) return;
        setStatus(dto);
        setStatusErr(null);
        setStatusUpdatedAt(clockNow());
      } catch (err) {
        if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
        setStatusErr(toErrorInfo(err));
      } finally {
        if (statusAbort.current === ac) {
          statusAbort.current = null;
          statusInFlight.current = false;
          if (aliveRef.current) setStatusLoading(false);
        }
      }
    },
    [api, aliveRef],
  );

  const cancelStatus = useCallback(() => {
    cancelController(statusAbort);
    statusInFlight.current = false;
  }, []);

  // 初始状态加载（api 身份变化时重新加载）；与轮询/可见性监听分离，避免调刷新间隔打断检索
  useEffect(() => {
    void loadStatus(true);
    return () => {
      cancelController(statusAbort);
      statusInFlight.current = false;
    };
  }, [loadStatus]);

  // 周期刷新仅状态，页面隐藏时跳过；在途时合并后台请求，防止慢接口 + 短间隔形成请求风暴
  useEffect(() => {
    if (refreshMs <= 0) return undefined;
    const onVisible = (): void => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        void loadStatus(false);
      }
    };
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void loadStatus(false);
    }, refreshMs);
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", onVisible);
    }
    return () => {
      clearInterval(timer);
      if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
        document.removeEventListener("visibilitychange", onVisible);
      }
    };
  }, [loadStatus, refreshMs]);

  return { status, statusErr, statusLoading, statusUpdatedAt, loadStatus, cancelStatus };
}
