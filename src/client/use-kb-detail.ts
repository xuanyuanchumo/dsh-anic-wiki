/**
 * 知识库详情页数据 Hook：按选中知识库懒加载详情、切换上限、状态刷新下线回退。
 * 职责：同源 GET /kb 请求取消、错误保留旧详情、选中态与状态列表对齐；不渲染 UI。
 * 边界：不 import node:*；不直接读写存储；可注入 UiApi 供测试。
 * 失败模式：错误归一为 {code, fix}，保留上次成功详情；卸载/切换终止在途请求。
 * 质量属性：FR-29、FR-31、REL-05、MNT-01。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { UiApi } from "./api";
import type { KnowledgeBaseDetailDto, KnowledgeBasePageDetailDto, StatusDto } from "../shared/dto";
import type { ErrorInfo } from "./views/ErrorBox";
import type { WorkbenchTabId } from "./views/WorkbenchChrome";
import { cancelController, isAbort, toErrorInfo } from "./workbench-utils";

export interface UseKbDetailOptions {
  api: UiApi;
  aliveRef: { current: boolean };
  tab: WorkbenchTabId;
  setTab: (tab: WorkbenchTabId) => void;
  status: StatusDto | null;
}

export function useKbDetail(opts: UseKbDetailOptions) {
  const { api, aliveRef, tab, setTab, status } = opts;
  const [selectedKbId, setSelectedKbId] = useState("general");
  const [kbLimit, setKbLimit] = useState(20);
  const [kbDetail, setKbDetail] = useState<KnowledgeBaseDetailDto | null>(null);
  const [kbErr, setKbErr] = useState<ErrorInfo | null>(null);
  const [kbLoading, setKbLoading] = useState(false);
  const kbAbort = useRef<AbortController | null>(null);
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [pageDetail, setPageDetail] = useState<KnowledgeBasePageDetailDto | null>(null);
  const [pageErr, setPageErr] = useState<ErrorInfo | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const pageAbort = useRef<AbortController | null>(null);

  const closePage = useCallback(() => {
    cancelController(pageAbort);
    setPageLoading(false);
    setSelectedPageId(null);
    setPageDetail(null);
    setPageErr(null);
  }, []);

  const loadPageDetail = useCallback(
    async (kbId: string, pageId: string) => {
      cancelController(pageAbort);
      const ac = new AbortController();
      pageAbort.current = ac;
      setPageLoading(true);
      try {
        const dto = await api.kbPage(kbId, pageId, ac.signal);
        if (ac.signal.aborted || !aliveRef.current) return;
        setPageDetail(dto);
        setPageErr(null);
      } catch (err) {
        if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
        setPageErr(toErrorInfo(err));
      } finally {
        if (pageAbort.current === ac) {
          pageAbort.current = null;
          if (aliveRef.current) setPageLoading(false);
        }
      }
    },
    [api, aliveRef],
  );

  const loadKbDetail = useCallback(
    async (kbId: string = selectedKbId, limit: number = kbLimit) => {
      cancelController(kbAbort);
      const ac = new AbortController();
      kbAbort.current = ac;
      setKbLoading(true);
      try {
        const dto = await api.kb(kbId, limit, ac.signal);
        if (ac.signal.aborted || !aliveRef.current) return;
        setKbDetail(dto);
        setKbErr(null);
      } catch (err) {
        if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
        setKbErr(toErrorInfo(err));
      } finally {
        if (kbAbort.current === ac) {
          kbAbort.current = null;
          if (aliveRef.current) setKbLoading(false);
        }
      }
    },
    [api, aliveRef, selectedKbId, kbLimit],
  );

  // 懒加载：切到知识库页且当前库无匹配详情、无在途请求、无错误时加载
  useEffect(() => {
    if (tab === "kb" && !kbLoading && !kbErr && kbDetail?.kb.id !== selectedKbId) {
      void loadKbDetail(selectedKbId, kbLimit);
    }
  }, [tab, kbLoading, kbErr, kbDetail, selectedKbId, kbLimit, loadKbDetail]);

  // 状态刷新后发现所选知识库已下线：回退默认写入库（不可用则第一项）
  useEffect(() => {
    if (!status?.knowledgeBases || status.knowledgeBases.length === 0) return;
    if (status.knowledgeBases.some((kb) => kb.id === selectedKbId)) return;
    const fallback = status.knowledgeBaseConfig?.defaultWrite ?? status.knowledgeBases[0]!.id;
    const next = status.knowledgeBases.some((kb) => kb.id === fallback)
      ? fallback
      : status.knowledgeBases[0]!.id;
    setSelectedKbId(next);
    setKbDetail(null);
    setKbErr(null);
    closePage();
  }, [status, selectedKbId, closePage]);

  const selectKb = (kbId: string): void => {
    if (kbId === selectedKbId) return;
    setSelectedKbId(kbId);
    setKbDetail(null);
    setKbErr(null);
    closePage();
    void loadKbDetail(kbId, kbLimit);
  };

  const changeKbLimit = (next: number): void => {
    const clamped = next === 50 ? 50 : 20;
    setKbLimit(clamped);
    void loadKbDetail(selectedKbId, clamped);
  };

  const openPage = (pageId: string): void => {
    if (pageId === selectedPageId && !pageErr) return;
    setSelectedPageId(pageId);
    setPageDetail(null);
    setPageErr(null);
    void loadPageDetail(selectedKbId, pageId);
  };

  /** 从健康巡检等跨视图入口打开指定知识库的只读页面：同步切换知识库并加载页面。 */
  const openPageInKb = (kbId: string, pageId: string): void => {
    setTab("kb");
    if (kbId !== selectedKbId || kbDetail?.kb.id !== kbId) {
      setSelectedKbId(kbId);
      setKbDetail(null);
      setKbErr(null);
      void loadKbDetail(kbId, kbLimit);
    }
    cancelController(pageAbort);
    setSelectedPageId(pageId);
    setPageDetail(null);
    setPageErr(null);
    void loadPageDetail(kbId, pageId);
  };

  const retryPage = (): void => {
    if (selectedPageId) void loadPageDetail(selectedKbId, selectedPageId);
  };

  const reloadPage = useCallback(async () => {
    if (selectedPageId) await loadPageDetail(selectedKbId, selectedPageId);
  }, [selectedPageId, selectedKbId, loadPageDetail]);

  /** 打开独立知识库页并定位到指定知识库。 */
  const openKbPage = (kbId?: string): void => {
    const target = kbId ?? selectedKbId;
    setTab("kb");
    if (target !== selectedKbId) {
      setSelectedKbId(target);
      setKbDetail(null);
      setKbErr(null);
      closePage();
    } else if (kbDetail === null && !kbLoading && !kbErr) {
      void loadKbDetail(target, kbLimit);
    }
  };

  const cancelKb = useCallback(() => {
    cancelController(kbAbort);
    cancelController(pageAbort);
  }, []);

  return {
    selectedKbId,
    kbDetail,
    kbErr,
    kbLoading,
    kbLimit,
    loadKbDetail,
    selectKb,
    changeKbLimit,
    openKbPage,
    retryKb: () => void loadKbDetail(selectedKbId, kbLimit),
    cancelKb,
    selectedPageId,
    pageDetail,
    pageErr,
    pageLoading,
    openPage,
    openPageInKb,
    closePage,
    retryPage,
    reloadPage,
  };
}
