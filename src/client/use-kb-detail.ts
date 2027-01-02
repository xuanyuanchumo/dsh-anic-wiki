/**
 * 知识库详情页数据 Hook：知识库目录选择/分页/懒加载/下线回退，并组合只读阅读器与学习辅助。
 * 职责：同源 GET /kb 请求取消；错误保留旧详情；联动学习辅助重置与阅读器关闭；不直接读写存储、不发起模型调用。
 * 失败模式：错误归一为 {code, fix}，保留上次成功详情；卸载/切换终止在途请求。质量属性：FR-29/31/39/40/41/55、REL-05、MNT-01。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { UiApi } from "./api";
import type { KnowledgeBaseDetailDto, StatusDto } from "../shared/dto";
import type { ErrorInfo } from "./views/ErrorBox";
import type { WorkbenchTabId } from "./views/WorkbenchChrome";
import { useKbReader } from "./use-kb-reader";
import { useKbStudy } from "./use-kb-study";
import { cancelController, isAbort, toErrorInfo } from "./workbench-utils";
import { normalizeKbListKeyword } from "../shared/kb-list-filter";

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
  /** 分类筛选（v0.14.0）：按页面类型 / 文档来源类型过滤服务端分页；all 表示不过滤。 */
  const [kbPageType, setKbPageTypeState] = useState("all");
  const [kbDocType, setKbDocTypeState] = useState("all");
  /** 清单关键词（v0.15.0）：统一过滤页面/文档清单，分类计数与流转汇总仍基于全量。 */
  const [kbKeyword, setKbKeyword] = useState("");
  const [kbDetail, setKbDetail] = useState<KnowledgeBaseDetailDto | null>(null);
  const [kbErr, setKbErr] = useState<ErrorInfo | null>(null);
  const [kbLoading, setKbLoading] = useState(false);
  const kbAbort = useRef<AbortController | null>(null);
  const {
    studyResult,
    studyErr,
    studyLoading,
    studyKnowledge: runStudy,
    resetStudy,
    cancelStudy,
  } = useKbStudy({ api, aliveRef });

  const loadKbDetail = useCallback(
    async (
      kbId: string = selectedKbId,
      limit: number = kbLimit,
      page = 1,
      docPage = 1,
      pageType: string = kbPageType,
      docType: string = kbDocType,
      keyword: string = kbKeyword,
    ) => {
      cancelController(kbAbort);
      const ac = new AbortController();
      kbAbort.current = ac;
      setKbLoading(true);
      try {
        const normalizedKeyword = normalizeKbListKeyword(keyword);
        const filters =
          pageType !== "all" || docType !== "all" || normalizedKeyword !== ""
            ? {
                ...(pageType !== "all" ? { pageType } : {}),
                ...(docType !== "all" ? { documentSourceType: docType } : {}),
                ...(normalizedKeyword ? { keyword: normalizedKeyword } : {}),
              }
            : undefined;
        const dto = filters
          ? await api.kb(kbId, limit, ac.signal, page, docPage, filters)
          : await api.kb(kbId, limit, ac.signal, page, docPage);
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
    [api, aliveRef, selectedKbId, kbLimit, kbPageType, kbDocType, kbKeyword],
  );

  const ensureKb = (kbId: string): void => {
    setTab("kb");
    if (kbId !== selectedKbId || kbDetail?.kb.id !== kbId) {
      setSelectedKbId(kbId);
      setKbDetail(null);
      setKbErr(null);
      setKbPage(1);
      setKbDocPage(1);
      setKbPageTypeState("all");
      setKbDocTypeState("all");
      setKbKeyword("");
      void loadKbDetail(kbId, kbLimit, 1, 1, "all", "all", "");
    } else if (kbDetail === null && !kbLoading) {
      // 从检索/召回/提案跨视图打开同一知识库时若此前详情失败，清错重试，避免停在旧错误态。
      setKbErr(null);
      void loadKbDetail(kbId, kbLimit, kbPage, kbDocPage, kbPageType, kbDocType, kbKeyword);
    }
  };
  const reader = useKbReader({ api, aliveRef, kbId: selectedKbId, ensureKb, resetStudy });
  const { closePage, closeDoc } = reader;

  // 懒加载：切到知识库页且当前库无匹配详情、无在途请求、无错误时加载
  useEffect(() => {
    if (tab === "kb" && !kbLoading && !kbErr && kbDetail?.kb.id !== selectedKbId) {
      void loadKbDetail(selectedKbId, kbLimit, 1, 1, kbPageType, kbDocType, kbKeyword);
    }
  }, [
    tab,
    kbLoading,
    kbErr,
    kbDetail,
    selectedKbId,
    kbLimit,
    kbPageType,
    kbDocType,
    kbKeyword,
    loadKbDetail,
  ]);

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
    setKbPageTypeState("all");
    setKbDocTypeState("all");
    setKbKeyword("");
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
    setKbPageTypeState("all");
    setKbDocTypeState("all");
    setKbKeyword("");
    closePage();
    closeDoc();
    resetStudy();
    void loadKbDetail(kbId, kbLimit, 1, 1, "all", "all", "");
  };

  const changeKbLimit = (next: number): void => {
    const clamped = Math.min(50, Math.max(1, Number.isFinite(next) ? Math.floor(next) : 20));
    setKbLimit(clamped);
    setKbPage(1);
    setKbDocPage(1);
    void loadKbDetail(selectedKbId, clamped, 1, 1, kbPageType, kbDocType, kbKeyword);
  };

  const changeKbPage = (next: number): void => {
    const page = Math.max(1, Math.floor(next));
    if (page === kbPage && kbDetail?.pagination?.pages.page === page) return;
    setKbPage(page);
    void loadKbDetail(selectedKbId, kbLimit, page, kbDocPage, kbPageType, kbDocType, kbKeyword);
  };

  const changeKbDocPage = (next: number): void => {
    const page = Math.max(1, Math.floor(next));
    if (page === kbDocPage && kbDetail?.pagination?.documents.page === page) return;
    setKbDocPage(page);
    void loadKbDetail(selectedKbId, kbLimit, kbPage, page, kbPageType, kbDocType, kbKeyword);
  };

  const changeKbPageType = (next: string): void => {
    setKbPageTypeState(next);
    setKbPage(1);
    void loadKbDetail(selectedKbId, kbLimit, 1, kbDocPage, next, kbDocType, kbKeyword);
  };

  const changeKbDocType = (next: string): void => {
    setKbDocTypeState(next);
    setKbDocPage(1);
    void loadKbDetail(selectedKbId, kbLimit, kbPage, 1, kbPageType, next, kbKeyword);
  };

  /** 统一关键词过滤（FR-87）：重置页面/文档分页并以当前分类条件重查。 */
  const changeKbKeyword = (next: string): void => {
    const keyword = normalizeKbListKeyword(next);
    setKbKeyword(keyword);
    setKbPage(1);
    setKbDocPage(1);
    void loadKbDetail(selectedKbId, kbLimit, 1, 1, kbPageType, kbDocType, keyword);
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
      setKbPageTypeState("all");
      setKbDocTypeState("all");
      setKbKeyword("");
      closePage();
      closeDoc();
      resetStudy();
    } else if (kbDetail === null && !kbLoading) {
      // 失败后再次从导航/检索进入同一知识库时清错重查，避免错误态锁死入口。
      setKbErr(null);
      void loadKbDetail(target, kbLimit, 1, 1, kbPageType, kbDocType, kbKeyword);
    }
  };

  const cancelKb = useCallback(() => {
    cancelController(kbAbort);
    reader.cancelReader();
    cancelStudy();
  }, [cancelStudy, reader.cancelReader]);

  return {
    selectedKbId,
    kbDetail,
    kbErr,
    kbLoading,
    kbLimit,
    kbPage,
    kbDocPage,
    kbPageType,
    kbDocType,
    kbKeyword,
    changeKbPage,
    changeKbDocPage,
    changeKbPageType,
    changeKbDocType,
    changeKbKeyword,
    loadKbDetail,
    selectKb,
    changeKbLimit,
    openKbPage,
    retryKb: () =>
      void loadKbDetail(selectedKbId, kbLimit, kbPage, kbDocPage, kbPageType, kbDocType, kbKeyword),
    cancelKb,
    ...reader,
    closeDocument: () => {
      closeDoc();
      resetStudy();
    },
    retryDocument: () => void reader.reloadDocument(),
    studyResult,
    studyErr,
    studyLoading,
    studyKnowledge: runStudy,
    resetStudy,
  };
}
