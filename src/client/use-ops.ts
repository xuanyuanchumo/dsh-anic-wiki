/**
 * 运维页面状态 Hook：提案详情、知识包管理（受控写 + 审计）、LLM Wiki 编译概览与只读预览。
 * 职责：懒加载、AbortController 取消过期请求、错误归一为 {code,fix}、写后读回最新快照；不渲染 UI。
 * 边界：仅调用同源运维接口；不自拼 URL/请求体（委派 api.ts 与 shared/ops-dto 校验）；不 import node:*。
 * 失败模式：网络/接口缺失归一为错误框，保留上次成功数据；卸载取消全部在途请求。
 * 质量属性：FR-58、FR-59、SEC-06、REL-05、COMPAT-02、MNT-01。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { UiApi } from "./api";
import type { PackActionRequestDto, PacksDto, ProposalDetailDto } from "../shared/ops-dto";
import type { ErrorInfo } from "./views/ErrorBox";
import type { WorkbenchTabId } from "./views/WorkbenchChrome";
import type {
  MaintenanceAction,
  MaintenanceDto,
  MaintenanceRunDto,
} from "../shared/maintenance-dto";
import { cancelController, isAbort, toErrorInfo } from "./workbench-utils";
import { useCompileOps } from "./use-compile-ops";

export interface UseOpsOptions {
  api: UiApi;
  aliveRef: { current: boolean };
  tab: WorkbenchTabId;
  /** 仅当宿主状态已报告配置了知识包时懒加载管理卡片，避免旧 Host 或缺存储摘要时多余请求。 */
  storageReady: boolean;
  /** 宿主状态已带 storage 摘要时懒加载存储维护操作台（不依赖是否配置知识包）。 */
  maintenanceReady?: boolean;
  /** 已注册知识库 ID（状态快照）：用于编译页清理已下线的知识库选择。 */
  kbIds?: readonly string[] | undefined;
  /** 维护操作或知识包启停/重导入完成后通知工作台静默刷新状态（最近同步/降级/待重载/计数）。 */
  onStorageChanged?: () => void;
}

export function useOps(opts: UseOpsOptions) {
  const {
    api,
    aliveRef,
    tab,
    storageReady,
    maintenanceReady = false,
    kbIds,
    onStorageChanged,
  } = opts;
  const [packs, setPacks] = useState<PacksDto | null>(null);
  const [packsErr, setPacksErr] = useState<ErrorInfo | null>(null);
  const [packsLoading, setPacksLoading] = useState(false);
  const [packBusy, setPackBusy] = useState<string | null>(null);
  const packBusyRef = useRef(false);
  const packsAbort = useRef<AbortController | null>(null);

  const loadPacks = useCallback(async () => {
    cancelController(packsAbort);
    const ac = new AbortController();
    packsAbort.current = ac;
    setPacksLoading(true);
    try {
      const dto = await api.packs(ac.signal);
      if (ac.signal.aborted || !aliveRef.current) return;
      setPacks(dto);
      setPacksErr(null);
    } catch (err) {
      if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
      setPacksErr(toErrorInfo(err));
    } finally {
      if (packsAbort.current === ac) {
        packsAbort.current = null;
        if (aliveRef.current) setPacksLoading(false);
      }
    }
  }, [api, aliveRef]);

  const managePack = useCallback(
    async (input: PackActionRequestDto) => {
      if (packBusyRef.current) return;
      packBusyRef.current = true;
      const key = `${input.action}:${input.packId}`;
      // 写操作优先：中止可能在途的旧读取；完成前保持 loading 避免懒加载 effect 立刻重触发新读。
      cancelController(packsAbort);
      setPackBusy(key);
      try {
        const next = await api.managePack(input);
        if (aliveRef.current) {
          cancelController(packsAbort);
          setPacks(next);
          setPacksErr(null);
          setPacksLoading(false);
          // 启停/重导入会改变索引与存储摘要（知识库计数、降级、知识包正常标记），静默刷新状态快照。
          onStorageChanged?.();
        }
      } catch (err) {
        if (aliveRef.current) {
          cancelController(packsAbort);
          setPacksErr(toErrorInfo(err));
          setPacksLoading(false);
        }
      } finally {
        packBusyRef.current = false;
        if (aliveRef.current) setPackBusy(null);
      }
    },
    [api, aliveRef, onStorageChanged],
  );

  const [maintenance, setMaintenance] = useState<MaintenanceDto | null>(null);
  const [maintenanceErr, setMaintenanceErr] = useState<ErrorInfo | null>(null);
  const [maintenanceLoading, setMaintenanceLoading] = useState(false);
  const [maintenanceBusy, setMaintenanceBusy] = useState<MaintenanceAction | null>(null);
  const maintenanceBusyRef = useRef(false);
  const [maintenanceResult, setMaintenanceResult] = useState<MaintenanceRunDto | null>(null);
  const maintenanceAbort = useRef<AbortController | null>(null);

  const loadMaintenance = useCallback(async () => {
    cancelController(maintenanceAbort);
    const ac = new AbortController();
    maintenanceAbort.current = ac;
    setMaintenanceLoading(true);
    try {
      const dto = await api.maintenance(ac.signal);
      if (ac.signal.aborted || !aliveRef.current) return;
      setMaintenance(dto);
      setMaintenanceErr(null);
    } catch (err) {
      if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
      setMaintenanceErr(toErrorInfo(err));
    } finally {
      if (maintenanceAbort.current === ac) {
        maintenanceAbort.current = null;
        if (aliveRef.current) setMaintenanceLoading(false);
      }
    }
  }, [api, aliveRef]);

  const runMaintenance = useCallback(
    async (action: MaintenanceAction) => {
      if (maintenanceBusyRef.current) return;
      maintenanceBusyRef.current = true;
      // 同一 tick 防重入由 ref 保证；中止在途读取，防止慢读晚到覆盖写后的最新维护快照。
      cancelController(maintenanceAbort);
      setMaintenanceBusy(action);
      setMaintenanceErr(null);
      setMaintenanceResult(null);
      try {
        const dto = await api.runMaintenance(action);
        if (!aliveRef.current) return;
        cancelController(maintenanceAbort);
        setMaintenanceResult(dto);
        setMaintenance(dto.maintenance);
        setMaintenanceLoading(false);
        onStorageChanged?.();
      } catch (err) {
        if (!aliveRef.current) return;
        cancelController(maintenanceAbort);
        setMaintenanceErr(toErrorInfo(err));
        setMaintenanceLoading(false);
      } finally {
        maintenanceBusyRef.current = false;
        if (aliveRef.current) setMaintenanceBusy(null);
      }
    },
    [api, aliveRef, onStorageChanged],
  );

  useEffect(() => {
    if (
      maintenanceReady &&
      tab === "status" &&
      maintenance === null &&
      !maintenanceLoading &&
      !maintenanceErr
    ) {
      void loadMaintenance();
    }
  }, [maintenanceReady, tab, maintenance, maintenanceLoading, maintenanceErr, loadMaintenance]);

  useEffect(() => {
    if (
      storageReady &&
      (tab === "status" || tab === "settings") &&
      packs === null &&
      !packsLoading &&
      !packsErr
    ) {
      void loadPacks();
    }
  }, [storageReady, tab, packs, packsLoading, packsErr, loadPacks]);

  const [proposalDetail, setProposalDetail] = useState<ProposalDetailDto | null>(null);
  const [proposalDetailId, setProposalDetailId] = useState<string | null>(null);
  const [proposalDetailErr, setProposalDetailErr] = useState<ErrorInfo | null>(null);
  const [proposalDetailLoading, setProposalDetailLoading] = useState(false);
  const detailAbort = useRef<AbortController | null>(null);

  const openProposalDetail = useCallback(
    async (proposalId: string) => {
      cancelController(detailAbort);
      const ac = new AbortController();
      detailAbort.current = ac;
      setProposalDetailId(proposalId);
      setProposalDetail(null);
      setProposalDetailErr(null);
      setProposalDetailLoading(true);
      try {
        const dto = await api.proposalDetail(proposalId, ac.signal);
        if (!ac.signal.aborted && aliveRef.current) setProposalDetail(dto);
      } catch (err) {
        if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
        setProposalDetailErr(toErrorInfo(err));
      } finally {
        if (detailAbort.current === ac) {
          detailAbort.current = null;
          if (aliveRef.current) setProposalDetailLoading(false);
        }
      }
    },
    [api, aliveRef],
  );

  const retryProposalDetail = useCallback(() => {
    if (proposalDetailId) void openProposalDetail(proposalDetailId);
  }, [proposalDetailId, openProposalDetail]);

  const closeProposalDetail = useCallback(() => {
    cancelController(detailAbort);
    setProposalDetailId(null);
    setProposalDetail(null);
    setProposalDetailErr(null);
    setProposalDetailLoading(false);
  }, []);

  const compileOps = useCompileOps({ api, aliveRef, tab, kbIds });

  // 卸载时中止全部在途运维请求，避免在卸载后 setState
  useEffect(
    () => () => {
      cancelController(packsAbort);
      cancelController(detailAbort);
      cancelController(maintenanceAbort);
    },
    [],
  );

  return {
    maintenance,
    maintenanceErr,
    maintenanceLoading,
    maintenanceBusy,
    maintenanceResult,
    loadMaintenance,
    runMaintenance,
    packs,
    packsErr,
    packsLoading,
    packBusy,
    loadPacks,
    managePack,
    proposalDetail,
    proposalDetailId,
    proposalDetailErr,
    proposalDetailLoading,
    openProposalDetail,
    retryProposalDetail,
    closeProposalDetail,
    ...compileOps,
  };
}
