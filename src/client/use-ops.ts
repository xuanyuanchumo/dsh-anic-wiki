/**
 * 运维页面状态 Hook：提案详情、知识包管理（受控写 + 审计）、LLM Wiki 编译概览与只读预览。
 * 职责：懒加载、AbortController 取消过期请求、错误归一为 {code,fix}、写后读回最新快照；不渲染 UI。
 * 边界：仅调用同源运维接口；不自拼 URL/请求体（委派 api.ts 与 shared/ops-dto 校验）；不 import node:*。
 * 失败模式：网络/接口缺失归一为错误框，保留上次成功数据；卸载取消全部在途请求。
 * 质量属性：FR-58、FR-59、SEC-06、REL-05、COMPAT-02、MNT-01。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { UiApi } from "./api";
import type {
  CompileOverviewDto,
  CompilePreviewDto,
  CompilePreviewRequestDto,
  PackActionRequestDto,
  PacksDto,
  ProposalDetailDto,
} from "../shared/ops-dto";
import type { ErrorInfo } from "./views/ErrorBox";
import type { WorkbenchTabId } from "./views/WorkbenchChrome";
import { cancelController, isAbort, toErrorInfo } from "./workbench-utils";

export interface UseOpsOptions {
  api: UiApi;
  aliveRef: { current: boolean };
  tab: WorkbenchTabId;
  /** 仅当宿主状态已报告配置了知识包时懒加载管理卡片，避免旧 Host 或缺存储摘要时多余请求。 */
  storageReady: boolean;
}

export function useOps(opts: UseOpsOptions) {
  const { api, aliveRef, tab, storageReady } = opts;
  const [packs, setPacks] = useState<PacksDto | null>(null);
  const [packsErr, setPacksErr] = useState<ErrorInfo | null>(null);
  const [packsLoading, setPacksLoading] = useState(false);
  const [packBusy, setPackBusy] = useState<string | null>(null);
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
      const key = `${input.action}:${input.packId}`;
      setPackBusy(key);
      try {
        const next = await api.managePack(input);
        if (aliveRef.current) {
          setPacks(next);
          setPacksErr(null);
        }
      } catch (err) {
        if (aliveRef.current) setPacksErr(toErrorInfo(err));
      } finally {
        if (aliveRef.current) setPackBusy(null);
      }
    },
    [api, aliveRef],
  );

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

  const [compileOverview, setCompileOverview] = useState<CompileOverviewDto | null>(null);
  const [compileErr, setCompileErr] = useState<ErrorInfo | null>(null);
  const [compileLoading, setCompileLoading] = useState(false);
  const [compileKb, setCompileKb] = useState("");
  const compileAbort = useRef<AbortController | null>(null);

  const loadCompileOverview = useCallback(
    async (kb?: string) => {
      cancelController(compileAbort);
      const ac = new AbortController();
      compileAbort.current = ac;
      setCompileLoading(true);
      try {
        const dto = await api.compileOverview(kb || undefined, ac.signal);
        if (ac.signal.aborted || !aliveRef.current) return;
        setCompileOverview(dto);
        setCompileErr(null);
      } catch (err) {
        if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
        setCompileErr(toErrorInfo(err));
      } finally {
        if (compileAbort.current === ac) {
          compileAbort.current = null;
          if (aliveRef.current) setCompileLoading(false);
        }
      }
    },
    [api, aliveRef],
  );

  useEffect(() => {
    if (tab === "compile" && compileOverview === null && !compileLoading && !compileErr) {
      void loadCompileOverview(compileKb || undefined);
    }
  }, [tab, compileOverview, compileLoading, compileErr, compileKb, loadCompileOverview]);

  const [compilePreview, setCompilePreview] = useState<CompilePreviewDto | null>(null);
  const [compilePreviewErr, setCompilePreviewErr] = useState<ErrorInfo | null>(null);
  const [compilePreviewLoading, setCompilePreviewLoading] = useState(false);
  const previewAbort = useRef<AbortController | null>(null);

  const runCompilePreview = useCallback(
    async (input: CompilePreviewRequestDto) => {
      cancelController(previewAbort);
      const ac = new AbortController();
      previewAbort.current = ac;
      setCompilePreviewLoading(true);
      setCompilePreviewErr(null);
      try {
        const dto = await api.compilePreview(
          { ...input, ...(compileKb ? { kb: compileKb } : {}) },
          ac.signal,
        );
        if (!ac.signal.aborted && aliveRef.current) setCompilePreview(dto);
      } catch (err) {
        if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
        setCompilePreviewErr(toErrorInfo(err));
      } finally {
        if (previewAbort.current === ac) {
          previewAbort.current = null;
          if (aliveRef.current) setCompilePreviewLoading(false);
        }
      }
    },
    [api, aliveRef, compileKb],
  );

  const changeCompileKb = useCallback(
    (kb: string) => {
      setCompileKb(kb);
      setCompilePreview(null);
      setCompilePreviewErr(null);
      void loadCompileOverview(kb || undefined);
    },
    [loadCompileOverview],
  );

  const clearCompilePreview = useCallback(() => {
    cancelController(previewAbort);
    setCompilePreview(null);
    setCompilePreviewErr(null);
    setCompilePreviewLoading(false);
  }, []);

  // 卸载时中止全部在途运维请求，避免在卸载后 setState
  useEffect(
    () => () => {
      cancelController(packsAbort);
      cancelController(detailAbort);
      cancelController(compileAbort);
      cancelController(previewAbort);
    },
    [],
  );

  return {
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
    compileOverview,
    compileErr,
    compileLoading,
    compileKb,
    loadCompileOverview,
    changeCompileKb,
    compilePreview,
    compilePreviewErr,
    compilePreviewLoading,
    runCompilePreview,
    clearCompilePreview,
  };
}
