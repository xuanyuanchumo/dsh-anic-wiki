/**
 * 学习辅助 Hook：封装 POST /kb/study 的显式调用、取消、错误归类与结果状态。
 * 边界：仅在用户触发时调用；不持久化模型输出；卸载/切换目标中止在途请求。
 */
import { useCallback, useRef, useState } from "react";
import type { UiApi } from "./api";
import type { KnowledgeBaseStudyRequestDto, KnowledgeBaseStudyResultDto } from "../shared/dto";
import type { ErrorInfo } from "./views/ErrorBox";
import { cancelController, isAbort, toErrorInfo } from "./workbench-utils";

export interface UseKbStudyOptions {
  api: UiApi;
  aliveRef: { current: boolean };
}

export function useKbStudy(opts: UseKbStudyOptions) {
  const { api, aliveRef } = opts;
  const [studyResult, setStudyResult] = useState<KnowledgeBaseStudyResultDto | null>(null);
  const [studyErr, setStudyErr] = useState<ErrorInfo | null>(null);
  const [studyLoading, setStudyLoading] = useState(false);
  const studyAbort = useRef<AbortController | null>(null);

  const cancelStudy = useCallback(() => {
    cancelController(studyAbort);
    setStudyLoading(false);
  }, []);

  const resetStudy = useCallback(() => {
    cancelController(studyAbort);
    setStudyLoading(false);
    setStudyResult(null);
    setStudyErr(null);
  }, []);

  const studyKnowledge = useCallback(
    async (input: KnowledgeBaseStudyRequestDto) => {
      cancelController(studyAbort);
      const ac = new AbortController();
      studyAbort.current = ac;
      setStudyLoading(true);
      setStudyResult(null);
      setStudyErr(null);
      try {
        const dto = await api.kbStudy(input, ac.signal);
        if (ac.signal.aborted || !aliveRef.current) return;
        setStudyResult(dto);
      } catch (err) {
        if (isAbort(err) || ac.signal.aborted || !aliveRef.current) return;
        setStudyErr(toErrorInfo(err));
      } finally {
        if (studyAbort.current === ac) {
          studyAbort.current = null;
          if (aliveRef.current) setStudyLoading(false);
        }
      }
    },
    [api, aliveRef],
  );

  return {
    studyResult,
    studyErr,
    studyLoading,
    studyKnowledge,
    resetStudy,
    cancelStudy,
  };
}
