/**
 * LLM Wiki 编译运维 Hook：概览懒加载、只读预览、知识库切换与在途请求取消。
 * 边界：仅调用同源编译接口；不渲染 UI、不自拼 URL；不写页面/提案/错题本。
 * 失败模式：错误归一为 {code,fix}，保留上次成功概览；切换知识库清空旧概览/预览并取消在途请求。
 * 质量属性：FR-58、SEC-06、REL-05、COMPAT-02、MNT-01。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { UiApi } from "./api-types";
import type {
  CompileOverviewDto,
  CompilePreviewDto,
  CompilePreviewRequestDto,
} from "../shared/ops-dto";
import type { ErrorInfo } from "./views/ErrorBox";
import type { WorkbenchTabId } from "./views/WorkbenchChrome";
import { cancelController, isAbort, toErrorInfo } from "./workbench-utils";

export interface UseCompileOpsOptions {
  api: UiApi;
  aliveRef: { current: boolean };
  tab: WorkbenchTabId;
  /** 已注册知识库 ID（来自状态快照）；提供时用于清理已下线的知识库选择，缺省（旧 Host）不清理。 */
  kbIds?: readonly string[] | undefined;
}

export function useCompileOps({ api, aliveRef, tab, kbIds }: UseCompileOpsOptions) {
  const [compileOverview, setCompileOverview] = useState<CompileOverviewDto | null>(null);
  const [compileErr, setCompileErr] = useState<ErrorInfo | null>(null);
  const [compileLoading, setCompileLoading] = useState(false);
  const [compileKb, setCompileKb] = useState("");
  const [compilePage, setCompilePage] = useState(1);
  const compileAbort = useRef<AbortController | null>(null);

  const loadCompileOverview = useCallback(
    async (kb?: string, page: number = compilePage) => {
      cancelController(compileAbort);
      const ac = new AbortController();
      compileAbort.current = ac;
      setCompileLoading(true);
      try {
        const dto = await api.compileOverview(kb || undefined, ac.signal, page > 1 ? page : 1, 20);
        if (ac.signal.aborted || !aliveRef.current) return;
        setCompileOverview(dto);
        setCompilePage(dto.pagination?.page ?? 1);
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
    [api, aliveRef, compilePage],
  );

  useEffect(() => {
    if (tab === "compile" && compileOverview === null && !compileLoading && !compileErr) {
      void loadCompileOverview(compileKb || undefined, compilePage);
    }
  }, [
    tab,
    compileOverview,
    compileLoading,
    compileErr,
    compileKb,
    compilePage,
    loadCompileOverview,
  ]);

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
      // 新一轮预览在途/失败时不得继续展示旧成功结果；显式 input.kb 优先于当前选择。
      setCompilePreview(null);
      try {
        const dto = await api.compilePreview(
          { ...input, ...(compileKb && !input.kb ? { kb: compileKb } : {}) },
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
      cancelController(previewAbort);
      setCompilePreview(null);
      setCompilePreviewErr(null);
      setCompilePreviewLoading(false);
      cancelController(compileAbort);
      setCompileOverview(null);
      setCompileErr(null);
      setCompilePage(1);
      void loadCompileOverview(kb || undefined, 1);
    },
    [loadCompileOverview],
  );

  const changeCompilePage = useCallback(
    (next: number) => {
      const page = Math.max(1, Math.floor(next));
      if (page === compilePage) return;
      setCompilePage(page);
      void loadCompileOverview(compileKb || undefined, page);
    },
    [compileKb, compilePage, loadCompileOverview],
  );

  const clearCompilePreview = useCallback(() => {
    cancelController(previewAbort);
    setCompilePreview(null);
    setCompilePreviewErr(null);
    setCompilePreviewLoading(false);
  }, []);

  // 状态刷新发现所选自定义知识库已下线：回退默认知识库并重载概览，避免停在 unknown_kb 错误。
  useEffect(() => {
    if (!compileKb || !kbIds) return;
    if (kbIds.includes(compileKb)) return;
    changeCompileKb("");
  }, [kbIds, compileKb, changeCompileKb]);

  useEffect(
    () => () => {
      cancelController(compileAbort);
      cancelController(previewAbort);
    },
    [],
  );

  return {
    compileOverview,
    compileErr,
    compileLoading,
    compileKb,
    compilePage,
    loadCompileOverview,
    changeCompileKb,
    changeCompilePage,
    compilePreview,
    compilePreviewErr,
    compilePreviewLoading,
    runCompilePreview,
    clearCompilePreview,
  };
}
