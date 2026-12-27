/**
 * 知识库只读阅读器 Hook：页面/文档详情加载、引用片段定位、翻页、重试与请求取消。
 * 职责：同源 GET /kb/page、/kb/document 请求取消；保留上次成功详情；跨库打开时委托父级加载知识库目录。
 * 失败模式：错误归一为 {code, fix}；卸载/切换/关闭终止在途请求且不再 setState。
 * 质量属性：FR-29/31/39/40/41/55、REL-05、MNT-01。
 */
import { useCallback, useRef, useState } from "react";
import type { UiApi } from "./api";
import type { KnowledgeBaseDocumentDetailDto, KnowledgeBasePageDetailDto } from "../shared/dto";
import { DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE } from "../shared/kb-study";
import type { ErrorInfo } from "./views/ErrorBox";
import { cancelController, isAbort, toErrorInfo } from "./workbench-utils";

export interface UseKbReaderOptions {
  api: UiApi;
  aliveRef: { current: boolean };
  kbId: string;
  /** 打开知识库页（若需切换知识库，由父级同步切换并加载目录）。 */
  ensureKb: (kbId: string) => void;
  resetStudy: () => void;
}

export function useKbReader(opts: UseKbReaderOptions) {
  const { api, aliveRef, kbId, ensureKb, resetStudy } = opts;
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [pageDetail, setPageDetail] = useState<KnowledgeBasePageDetailDto | null>(null);
  const [pageErr, setPageErr] = useState<ErrorInfo | null>(null);
  const [pageLoading, setPageLoading] = useState(false);
  const pageAbort = useRef<AbortController | null>(null);
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [docDetail, setDocDetail] = useState<KnowledgeBaseDocumentDetailDto | null>(null);
  const [docErr, setDocErr] = useState<ErrorInfo | null>(null);
  const [docLoading, setDocLoading] = useState(false);
  /** 引用定位目标片段：仅在命中的当前页高亮；手动翻页/切换文档/关闭时清除。 */
  const [focusChunkId, setFocusChunkId] = useState<number | null>(null);
  const docAbort = useRef<AbortController | null>(null);

  const closeDoc = useCallback(() => {
    cancelController(docAbort);
    setDocLoading(false);
    setSelectedDocId(null);
    setDocDetail(null);
    setDocErr(null);
    setFocusChunkId(null);
  }, []);

  const closePage = useCallback(() => {
    cancelController(pageAbort);
    setPageLoading(false);
    setSelectedPageId(null);
    setPageDetail(null);
    setPageErr(null);
  }, []);

  const loadPageDetail = useCallback(
    async (targetKbId: string, pageId: string) => {
      cancelController(pageAbort);
      const ac = new AbortController();
      pageAbort.current = ac;
      setPageLoading(true);
      try {
        const dto = await api.kbPage(targetKbId, pageId, ac.signal);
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

  const loadDocDetail = useCallback(
    async (
      targetKbId: string,
      docId: string,
      page = 1,
      limit = DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE,
      focusChunkIdRaw?: number | null,
    ) => {
      cancelController(docAbort);
      const ac = new AbortController();
      docAbort.current = ac;
      setDocLoading(true);
      try {
        const dto = await api.kbDocument(
          targetKbId,
          docId,
          page,
          limit,
          ac.signal,
          focusChunkIdRaw ?? undefined,
        );
        if (ac.signal.aborted || !aliveRef.current) return;
        setDocDetail(dto);
        const landed = dto.focusChunkId ?? focusChunkIdRaw;
        const hit = landed != null && dto.chunks.some((chunk) => chunk.chunkId === landed);
        setFocusChunkId(hit ? landed : null);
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

  const openPage = (pageId: string): void => {
    if (pageId === selectedPageId && !pageErr) {
      closePage();
      return;
    }
    closeDoc();
    resetStudy();
    setSelectedPageId(pageId);
    setPageDetail(null);
    setPageErr(null);
    void loadPageDetail(kbId, pageId);
  };

  const openDocument = (docId: string): void => {
    if (docId === selectedDocId && !docErr) {
      closeDoc();
      resetStudy();
      return;
    }
    closePage();
    resetStudy();
    setSelectedDocId(docId);
    setDocDetail(null);
    setDocErr(null);
    setFocusChunkId(null);
    void loadDocDetail(kbId, docId, 1, DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE);
  };

  /** 从检索结果/引用锚点打开指定知识库的文档并定位片段：同步切换知识库与页，按 chunkId 解析所在页。 */
  const openDocumentInKb = (targetKbId: string, docId: string, chunkId?: number): void => {
    ensureKb(targetKbId);
    closePage();
    resetStudy();
    cancelController(docAbort);
    setSelectedDocId(docId);
    setDocDetail(null);
    setDocErr(null);
    setFocusChunkId(chunkId ?? null);
    void loadDocDetail(targetKbId, docId, 1, DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE, chunkId ?? null);
  };

  /** 打开当前知识库内的引用片段（页面正文/学习辅助引用锚点）：同库归属已由 Host 校验。 */
  const openCitationInKb = (docId: string, chunkId: number): void => {
    openDocumentInKb(kbId, docId, chunkId);
  };

  /** 从健康巡检等跨视图入口打开指定知识库的只读页面：同步切换知识库并加载页面。 */
  const openPageInKb = (targetKbId: string, pageId: string): void => {
    ensureKb(targetKbId);
    closeDoc();
    resetStudy();
    cancelController(pageAbort);
    setSelectedPageId(pageId);
    setPageDetail(null);
    setPageErr(null);
    void loadPageDetail(targetKbId, pageId);
  };

  const retryPage = (): void => {
    if (selectedPageId) void loadPageDetail(kbId, selectedPageId);
  };

  const reloadPage = useCallback(async () => {
    if (selectedPageId) await loadPageDetail(kbId, selectedPageId);
  }, [selectedPageId, kbId, loadPageDetail]);

  const changeDocumentPage = (next: number): void => {
    if (!selectedDocId) return;
    const page = Math.max(1, Math.floor(next));
    if (page === docDetail?.pagination.page) return;
    setFocusChunkId(null);
    void loadDocDetail(kbId, selectedDocId, page, DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE);
  };

  /** 重试/刷新当前文档：保留当前页与引用定位片段。 */
  const reloadSelectedDoc = useCallback(async (): Promise<void> => {
    if (!selectedDocId) return;
    await loadDocDetail(
      kbId,
      selectedDocId,
      docDetail?.pagination.page ?? 1,
      DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE,
      focusChunkId,
    );
  }, [selectedDocId, kbId, docDetail, focusChunkId, loadDocDetail]);

  const cancelReader = useCallback(() => {
    cancelController(pageAbort);
    cancelController(docAbort);
  }, []);

  return {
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
    openDocumentInKb,
    openCitationInKb,
    closeDoc,
    changeDocumentPage,
    focusChunkId,
    reloadDocument: reloadSelectedDoc,
    cancelReader,
  };
}
