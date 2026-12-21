/**
 * 知识库详情页数据 Hook：按选中知识库懒加载分页详情、页面/文档只读阅读器、上限与状态刷新下线回退。
 * 职责：同源 GET /kb、/kb/page、/kb/document 请求取消；错误保留旧详情；选中态与状态列表对齐；联动学习辅助重置。
 * 边界：不 import node:*；不直接读写存储；不发起模型调用（委托 useKbStudy，仅显式操作触发）。
 * 失败模式：错误归一为 {code, fix}，保留上次成功详情；卸载/切换终止在途请求。
 * 质量属性：FR-29、FR-31、FR-39、FR-40、FR-41、REL-05、MNT-01。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { UiApi } from "./api";
import type {
  KnowledgeBaseDetailDto,
  KnowledgeBaseDocumentDetailDto,
  KnowledgeBasePageDetailDto,
  KnowledgeBaseStudyRequestDto,
  StatusDto,
} from "../shared/dto";
import { DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE } from "../shared/kb-study";
import type { ErrorInfo } from "./views/ErrorBox";
import type { WorkbenchTabId } from "./views/WorkbenchChrome";
import { useKbStudy } from "./use-kb-study";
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
  const [kbPage, setKbPage] = useState(1);
  const [kbDocPage, setKbDocPage] = useState(1);
  const [kbDetail, setKbDetail] = useState<KnowledgeBaseDetailDto | null>(null);
  const [kbErr, setKbErr] = useState<ErrorInfo | null>(null);
  const [kbLoading, setKbLoading] = useState(false);
  const kbAbort = useRef<AbortController | null>(null);
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [pageDetail, setPageDetail] = useState<KnowledgeBasePageDetailDto | null>(null);
  const [pageErr, setPageErr] = useState<ErrorInfo | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const pageAbort = useRef<AbortController | null>(null);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [docDetail, setDocDetail] = useState<KnowledgeBaseDocumentDetailDto | null>(null);
  const [docErr, setDocErr] = useState<ErrorInfo | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  const docAbort = useRef<AbortController | null>(null);
  const {
    studyResult,
    studyErr,
    studyLoading,
    studyKnowledge: runStudy,
    resetStudy,
    cancelStudy,
  } = useKbStudy({ api, aliveRef });

  const closeDoc = useCallback(() => {
    cancelController(docAbort);
    setDocLoading(false);
    setSelectedDocId(null);
    setDocDetail(null);
    setDocErr(null);
  }, []);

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
    async (kbId: string = selectedKbId, limit: number = kbLimit, page = 1, docPage = 1) => {
      cancelController(kbAbort);
      const ac = new AbortController();
      kbAbort.current = ac;
      setKbLoading(true);
      try {
        const dto = await api.kb(kbId, limit, ac.signal, page, docPage);
        if (ac.signal.aborted || !aliveRef.current) return;
        setKbDetail(dto);
        setKbPage(dto.pagination?.pages.page ?? page);
        setKbDocPage(dto.pagination?.documents.page ?? docPage);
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

  const loadDocDetail = useCallback(
    async (
      kbId: string,
      docId: string,
      page: number = 1,
      limit: number = DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE,
    ) => {
      cancelController(docAbort);
      const ac = new AbortController();
      docAbort.current = ac;
      setDocLoading(true);
      try {
        const dto = await api.kbDocument(kbId, docId, page, limit, ac.signal);
        if (ac.signal.aborted || !aliveRef.current) return;
        setDocDetail(dto);
        setDocErr(null);
      } catch (err) {
        if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
        setDocErr(toErrorInfo(err));
      } finally {
        if (docAbort.current === ac) {
          docAbort.current = null;
          if (aliveRef.current) setDocLoading(false);
        }
      }
    },
    [api, aliveRef],
  );

  // 懒加载：切到知识库页且当前库无匹配详情、无在途请求、无错误时加载
  useEffect(() => {
    if (tab === "kb" && !kbLoading && !kbErr && kbDetail?.kb.id !== selectedKbId) {
      void loadKbDetail(selectedKbId, kbLimit, 1, 1);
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
    setKbPage(1);
    setKbDocPage(1);
    closePage();
    closeDoc();
    resetStudy();
  }, [status, selectedKbId, closePage, closeDoc, resetStudy]);

  const selectKb = (kbId: string): void => {
    if (kbId === selectedKbId) return;
    setSelectedKbId(kbId);
    setKbDetail(null);
    setKbErr(null);
    setKbPage(1);
    setKbDocPage(1);
    closePage();
    closeDoc();
    resetStudy();
    void loadKbDetail(kbId, kbLimit, 1, 1);
  };

  const changeKbLimit = (next: number): void => {
    const clamped = Math.min(50, Math.max(1, Number.isFinite(next) ? Math.floor(next) : 20));
    setKbLimit(clamped);
    setKbPage(1);
    setKbDocPage(1);
    void loadKbDetail(selectedKbId, clamped, 1, 1);
  };

  const changeKbPage = (next: number): void => {
    const page = Math.max(1, Math.floor(next));
    if (page === kbPage && kbDetail?.pagination?.pages.page === page) return;
    setKbPage(page);
    void loadKbDetail(selectedKbId, kbLimit, page, kbDocPage);
  };

  const changeKbDocPage = (next: number): void => {
    const page = Math.max(1, Math.floor(next));
    if (page === kbDocPage && kbDetail?.pagination?.documents.page === page) return;
    setKbDocPage(page);
    void loadKbDetail(selectedKbId, kbLimit, kbPage, page);
  };

  const openPage = (pageId: string): void => {
    if (pageId === selectedPageId && !pageErr) {
      closeDoc();
      return;
    }
    closeDoc();
    resetStudy();
    setSelectedPageId(pageId);
    setPageDetail(null);
    setPageErr(null);
    void loadPageDetail(selectedKbId, pageId);
  };

  const openDocument = (docId: string): void => {
    if (docId === selectedDocId && !docErr) {
      closePage();
      return;
    }
    closePage();
    resetStudy();
    setSelectedDocId(docId);
    setDocDetail(null);
    setDocErr(null);
    void loadDocDetail(selectedKbId, docId, 1, DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE);
  };

  /** 从健康巡检等跨视图入口打开指定知识库的只读页面：同步切换知识库并加载页面。 */
  const openPageInKb = (kbId: string, pageId: string): void => {
    setTab("kb");
    closeDoc();
    resetStudy();
    if (kbId !== selectedKbId || kbDetail?.kb.id !== kbId) {
      setSelectedKbId(kbId);
      setKbDetail(null);
      setKbErr(null);
      setKbPage(1);
      setKbDocPage(1);
      void loadKbDetail(kbId, kbLimit, 1, 1);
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

  const changeDocumentPage = (next: number): void => {
    if (!selectedDocId) return;
    const page = Math.max(1, Math.floor(next));
    if (page === docDetail?.pagination.page) return;
    void loadDocDetail(selectedKbId, selectedDocId, page, DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE);
  };

  /** 打开独立知识库页并定位到指定知识库。 */
  const openKbPage = (kbId?: string): void => {
    const target = kbId ?? selectedKbId;
    setTab("kb");
    if (target !== selectedKbId) {
      setSelectedKbId(target);
      setKbDetail(null);
      setKbErr(null);
      setKbPage(1);
      setKbDocPage(1);
      closePage();
      closeDoc();
      resetStudy();
    } else if (kbDetail === null && !kbLoading && !kbErr) {
      void loadKbDetail(target, kbLimit, 1, 1);
    }
  };

  const cancelKb = useCallback(() => {
    cancelController(kbAbort);
    cancelController(pageAbort);
    cancelController(docAbort);
    cancelStudy();
  }, [cancelStudy]);

  const studyKnowledge = useCallback(
    async (input: KnowledgeBaseStudyRequestDto) => {
      await runStudy(input);
    },
    [runStudy],
  );

  return {
    selectedKbId,
    kbDetail,
    kbErr,
    kbLoading,
    kbLimit,
    kbPage,
    kbDocPage,
    changeKbPage,
    changeKbDocPage,
    loadKbDetail,
    selectKb,
    changeKbLimit,
    openKbPage,
    retryKb: () => void loadKbDetail(selectedKbId, kbLimit, kbPage, kbDocPage),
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
    selectedDocId,
    docDetail,
    docErr,
    docLoading,
    openDocument,
    closeDocument: () => {
      closeDoc();
      resetStudy();
    },
    retryDocument: () => {
      if (selectedDocId) {
        void loadDocDetail(
          selectedKbId,
          selectedDocId,
          docDetail?.pagination.page ?? 1,
          DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE,
        );
      }
    },
    changeDocumentPage,
    reloadDocument: async () => {
      if (selectedDocId) {
        await loadDocDetail(
          selectedKbId,
          selectedDocId,
          docDetail?.pagination.page ?? 1,
          DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE,
        );
      }
    },
    studyResult,
    studyErr,
    studyLoading,
    studyKnowledge,
    resetStudy,
  };
}
