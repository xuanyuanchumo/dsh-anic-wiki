/**
 * 健康巡检数据 Hook：按页签懒加载、知识库范围筛选、错误保留旧数据与重新加载。
 * 职责：同源 GET /health 请求取消、范围切换清旧结果、状态刷新下线当前范围时回退全部；不渲染 UI。
 * 边界：不 import node:*；不直接读写存储；可注入 UiApi 供测试。
 * 质量属性：FR-36、FR-28、REL-05、MNT-01。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { UiApi } from "./api";
import type { HealthOverviewDto, StatusDto } from "../shared/dto";
import type { ErrorInfo } from "./views/ErrorBox";
import type { WorkbenchTabId } from "./views/WorkbenchChrome";
import { cancelController, isAbort, toErrorInfo } from "./workbench-utils";

export interface UseHealthOptions {
  api: UiApi;
  aliveRef: { current: boolean };
  tab: WorkbenchTabId;
  status: StatusDto | null;
}

export function useHealth(opts: UseHealthOptions) {
  const { api, aliveRef, tab, status } = opts;
  const [healthKbFilter, setHealthKbFilter] = useState("all");
  const [health, setHealth] = useState<HealthOverviewDto | null>(null);
  const [healthErr, setHealthErr] = useState<ErrorInfo | null>(null);
  const [healthLoading, setHealthLoading] = useState(false);
  const healthAbort = useRef<AbortController | null>(null);

  const loadHealth = useCallback(
    async (kbFilter: string = healthKbFilter) => {
      cancelController(healthAbort);
      const ac = new AbortController();
      healthAbort.current = ac;
      setHealthLoading(true);
      try {
        const scope = kbFilter === "all" ? undefined : kbFilter;
        const dto = await api.health(scope, ac.signal);
        if (ac.signal.aborted || !aliveRef.current) return;
        setHealth(dto);
        setHealthErr(null);
      } catch (err) {
        if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
        setHealthErr(toErrorInfo(err));
      } finally {
        if (healthAbort.current === ac) {
          healthAbort.current = null;
          if (aliveRef.current) setHealthLoading(false);
        }
      }
    },
    [api, aliveRef, healthKbFilter],
  );

  // 懒加载：切到健康页签且当前无数据、无在途请求、无错误时加载
  useEffect(() => {
    if (tab === "health" && health === null && !healthLoading && !healthErr) {
      void loadHealth(healthKbFilter);
    }
  }, [tab, health, healthLoading, healthErr, healthKbFilter, loadHealth]);

  // 状态刷新发现当前筛选知识库已被移除：回退全部并清旧数据（停留在健康页签时立即重载）
  useEffect(() => {
    if (healthKbFilter === "all" || !status?.knowledgeBases || status.knowledgeBases.length === 0) {
      return;
    }
    if (status.knowledgeBases.some((kb) => kb.id === healthKbFilter)) return;
    setHealthKbFilter("all");
    setHealth(null);
    setHealthErr(null);
    if (tab === "health") void loadHealth("all");
  }, [status, healthKbFilter, tab, loadHealth]);

  const selectHealthKb = (next: string): void => {
    if (next === healthKbFilter) return;
    setHealthKbFilter(next);
    setHealth(null);
    setHealthErr(null);
    void loadHealth(next);
  };

  const cancelHealth = useCallback(() => {
    cancelController(healthAbort);
  }, []);

  return {
    health,
    healthErr,
    healthLoading,
    healthKbFilter,
    selectHealthKb,
    loadHealth,
    retryHealth: () => void loadHealth(healthKbFilter),
    cancelHealth,
  };
}
