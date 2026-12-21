/**
 * 宿主模型学习辅助面板：显式触发要点总结 / 复习题 / 基于当前内容的提问。
 * 边界：只读调用 DSH 默认模型；不写入知识库/不落盘；问题最长 500 字符；不渲染模型原始 HTML。
 * 质量属性：FR-41、SEC-03、SEC-06、RD-04、MNT-01。
 */
import { useState, type FormEvent } from "react";
import styles from "../workbench.module.css";
import panel from "./console-panel.module.css";
import chrome from "./chrome.module.css";
import kbReader from "./kb-reader.module.css";
import type {
  KnowledgeBaseStudyAction,
  KnowledgeBaseStudyRequestDto,
  KnowledgeBaseStudyResultDto,
  KnowledgeBaseStudyTarget,
} from "../../shared/dto";
import { MAX_STUDY_QUESTION_CHARS } from "../../shared/kb-study";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import { MarkdownLite } from "./MarkdownLite";

export interface StudyAssistantProps {
  targetType: KnowledgeBaseStudyTarget;
  kbId: string;
  targetId: string;
  result: KnowledgeBaseStudyResultDto | null;
  err: ErrorInfo | null;
  loading: boolean;
  onStudy: (input: KnowledgeBaseStudyRequestDto) => void | Promise<void>;
}

export function StudyAssistant(props: StudyAssistantProps) {
  const { targetType, kbId, targetId, result, err, loading, onStudy } = props;
  const [question, setQuestion] = useState("");
  const [lastRequest, setLastRequest] = useState<KnowledgeBaseStudyRequestDto | null>(null);
  const targetKey =
    targetType === "page"
      ? { targetType, kbId, pageId: targetId }
      : { targetType, kbId, docId: targetId };

  const run = (action: KnowledgeBaseStudyAction, text?: string): void => {
    const request: KnowledgeBaseStudyRequestDto = {
      ...targetKey,
      action,
      ...(action === "explain" && text ? { question: text } : {}),
    };
    setLastRequest(request);
    void onStudy(request);
  };

  const submitQuestion = (event: FormEvent): void => {
    event.preventDefault();
    const trimmed = question.trim();
    if (!trimmed || loading) return;
    run("explain", trimmed);
  };

  return (
    <section className={kbReader.study} aria-label="宿主模型学习辅助（只读）">
      <div className={kbReader.studyHead}>
        <div>
          <h5 className={kbReader.studyTitle}>学习辅助 · DSH 宿主模型</h5>
          <p className={styles.subtle}>
            仅在你点击时调用默认模型，不写入知识库、不保存生成结果；请结合原文核验。
          </p>
        </div>
        <div className={kbReader.studyActions}>
          <button
            type="button"
            className={chrome.button}
            disabled={loading}
            onClick={() => run("summary")}
          >
            <span>要点总结</span>
          </button>
          <button
            type="button"
            className={chrome.button}
            disabled={loading}
            onClick={() => run("quiz")}
          >
            <span>生成复习题</span>
          </button>
        </div>
      </div>
      <form className={kbReader.studyForm} onSubmit={submitQuestion}>
        <label className={kbReader.studyLabel} htmlFor={`study-q-${targetId}`}>
          就当前内容提问
        </label>
        <div className={kbReader.studyInputRow}>
          <input
            id={`study-q-${targetId}`}
            className={panel.input}
            type="text"
            value={question}
            maxLength={MAX_STUDY_QUESTION_CHARS}
            placeholder="例如：这个概念的适用边界是什么？"
            onChange={(event) => setQuestion(event.target.value)}
            disabled={loading}
          />
          <button
            type="submit"
            className={chrome.buttonPrimary}
            disabled={loading || question.trim() === ""}
          >
            <span>{loading ? "生成中…" : "提问"}</span>
          </button>
        </div>
      </form>
      {loading ? (
        <div className={styles.empty} role="status">
          正在调用 DSH 宿主默认模型…
        </div>
      ) : null}
      {err ? (
        <ErrorBox
          err={err}
          {...(lastRequest ? { onRetry: () => void onStudy(lastRequest) } : {})}
        />
      ) : null}
      {result ? (
        <div className={kbReader.studyResult} role="region" aria-label="宿主模型生成结果">
          <div className={kbReader.studyResultMeta}>
            <strong>{result.title}</strong>
            <span className={panel.codeChip}>
              {result.provider} / {result.model}
            </span>
            {result.degraded.length > 0 ? (
              <span className={panel.badgeMuted}>降级：{result.degraded.join("、")}</span>
            ) : null}
          </div>
          <MarkdownLite text={result.content} idPrefix="kb-study" />
          <p className={kbReader.studyNotice}>{result.notice}</p>
        </div>
      ) : null}
    </section>
  );
}
