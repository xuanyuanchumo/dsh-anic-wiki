/**
 * 宿主模型学习辅助面板：显式触发要点总结 / 复习题 / 基于当前内容的提问与多轮追问。
 * 边界：只读调用 DSH 默认模型；不写入知识库、不落盘（追问记录仅保存在组件内存，随面板卸载清空）；
 *       问题最长 500 字符；追问最多回传最近 4 轮且受共享预算裁剪；不渲染模型原始 HTML。
 * 质量属性：FR-41、FR-55、SEC-03、SEC-06、RD-04、MNT-01。
 */
import { useEffect, useRef, useState, type FormEvent } from "react";
import styles from "../workbench.module.css";
import panel from "./console-panel.module.css";
import chrome from "./chrome.module.css";
import kbReader from "./kb-reader.module.css";
import type {
  KnowledgeBaseStudyAction,
  KnowledgeBaseStudyCitationDto,
  KnowledgeBaseStudyRequestDto,
  KnowledgeBaseStudyResultDto,
  KnowledgeBaseStudyTarget,
} from "../../shared/dto";
import {
  MAX_STUDY_HISTORY_TURNS,
  MAX_STUDY_QUESTION_CHARS,
  buildStudyHistory,
} from "../../shared/kb-study";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import { MarkdownLite, type CitationClickHandler } from "./MarkdownLite";

/** 面板内最多展示的追问轮数；实际回传模型的上下文由 buildStudyHistory 取最近 4 轮。 */
const MAX_THREAD_ITEMS = 6;

interface StudyThreadItem {
  question: string;
  answer: string;
  citations?: KnowledgeBaseStudyCitationDto[];
}

export interface StudyAssistantProps {
  targetType: KnowledgeBaseStudyTarget;
  kbId: string;
  targetId: string;
  result: KnowledgeBaseStudyResultDto | null;
  err: ErrorInfo | null;
  loading: boolean;
  onStudy: (input: KnowledgeBaseStudyRequestDto) => void | Promise<void>;
  /** 点击引用依据/正文引用锚点时定位到文档片段（由上层切换阅读器）。 */
  onOpenCitation?: CitationClickHandler;
}

function renderCitations(
  citations: KnowledgeBaseStudyCitationDto[],
  prefix: string,
  onOpenCitation?: CitationClickHandler,
) {
  return (
    <div className={kbReader.studyCitations} aria-label="引用依据">
      <span className={kbReader.studyCitationsLabel}>引用依据</span>
      <div className={kbReader.studyCitationList}>
        {citations.map((citation, index) => {
          const key = `${prefix}-${citation.docId}#${citation.chunkId}`;
          const label = `依据 ${index + 1} · ${citation.label}`;
          return onOpenCitation ? (
            <button
              key={key}
              type="button"
              className={kbReader.studyCitation}
              title={`查看原文片段 ${citation.docId}#${citation.chunkId}`}
              aria-label={`查看引用依据 ${index + 1}：${citation.label}（${citation.docId}#${citation.chunkId}）`}
              onClick={() => onOpenCitation(citation.docId, citation.chunkId)}
            >
              {label}
            </button>
          ) : (
            <span key={key} className={kbReader.studyCitation}>
              {label}
            </span>
          );
        })}
      </div>
    </div>
  );
}

export function StudyAssistant(props: StudyAssistantProps) {
  const { targetType, kbId, targetId, result, err, loading, onStudy, onOpenCitation } = props;
  const [question, setQuestion] = useState("");
  const [lastRequest, setLastRequest] = useState<KnowledgeBaseStudyRequestDto | null>(null);
  const [thread, setThread] = useState<StudyThreadItem[]>([]);
  const pendingQuestionRef = useRef<string | null>(null);
  const targetKey =
    targetType === "page"
      ? { targetType, kbId, pageId: targetId }
      : { targetType, kbId, docId: targetId };

  // 成功返回 explain 结果时，把本次问答追加到内存追问记录（重试/重复渲染由 pendingQuestionRef 去重）。
  // 若旧 Host 返回的结果不带引用锚点/历史轮数，此逻辑照常工作（fail-soft）。
  useEffect(() => {
    if (!result || result.action !== "explain") return;
    const asked = pendingQuestionRef.current;
    if (!asked) return;
    pendingQuestionRef.current = null;
    const citations =
      result.citations && result.citations.length > 0 ? result.citations : undefined;
    setThread((prev) =>
      [
        ...prev,
        { question: asked, answer: result.content, ...(citations ? { citations } : {}) },
      ].slice(-MAX_THREAD_ITEMS),
    );
    setQuestion("");
  }, [result]);

  const dispatch = (request: KnowledgeBaseStudyRequestDto): void => {
    pendingQuestionRef.current =
      request.action === "explain" && request.question ? request.question : null;
    setLastRequest(request);
    void onStudy(request);
  };

  const run = (action: KnowledgeBaseStudyAction, text?: string): void => {
    const history = action === "explain" ? buildStudyHistory(thread) : [];
    const request: KnowledgeBaseStudyRequestDto = {
      ...targetKey,
      action,
      ...(action === "explain" && text ? { question: text } : {}),
      ...(history.length > 0 ? { history } : {}),
    };
    dispatch(request);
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
            placeholder={
              thread.length > 0
                ? "继续追问，例如：能结合当前资料举个例子吗？"
                : "例如：这个概念的适用边界是什么？"
            }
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
      {thread.length > 0 ? (
        <div className={kbReader.studyThread} aria-label="追问记录">
          <div className={kbReader.studyThreadHead}>
            <span className={panel.badgeMuted}>
              追问记录 · {thread.length} 轮（仅本次会话内存保留，最多取最近{" "}
              {MAX_STUDY_HISTORY_TURNS} 轮作为上下文）
            </span>
            <button
              type="button"
              className={chrome.smallButton}
              disabled={loading}
              aria-label="清除追问记录"
              onClick={() => setThread([])}
            >
              清除追问
            </button>
          </div>
          <ol className={kbReader.studyThreadList}>
            {thread.map((turn, index) => (
              <li key={`${index}-${turn.question}`} className={kbReader.studyTurn}>
                <div className={kbReader.studyTurnQ}>
                  <span className={panel.badge}>第 {index + 1} 轮</span>
                  <span>{turn.question}</span>
                </div>
                <details className={kbReader.studyTurnDetails}>
                  <summary>查看此前回答</summary>
                  <MarkdownLite
                    text={turn.answer}
                    idPrefix={`kb-study-turn-${index}`}
                    {...(onOpenCitation ? { onCitationClick: onOpenCitation } : {})}
                  />
                  {turn.citations
                    ? renderCitations(turn.citations, `turn-${index}`, onOpenCitation)
                    : null}
                </details>
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      {loading ? (
        <div className={styles.empty} role="status">
          正在调用 DSH 宿主默认模型…
        </div>
      ) : null}
      {err ? (
        <ErrorBox err={err} {...(lastRequest ? { onRetry: () => dispatch(lastRequest) } : {})} />
      ) : null}
      {result ? (
        <div className={kbReader.studyResult} role="region" aria-label="宿主模型生成结果">
          <div className={kbReader.studyResultMeta}>
            <strong>{result.title}</strong>
            <span className={panel.codeChip}>
              {result.provider} / {result.model}
            </span>
            {typeof result.historyUsed === "number" && result.historyUsed > 0 ? (
              <span className={panel.badgeMuted}>已结合 {result.historyUsed} 轮追问</span>
            ) : null}
            {result.degraded.length > 0 ? (
              <span className={panel.badgeMuted}>降级：{result.degraded.join("、")}</span>
            ) : null}
          </div>
          <MarkdownLite
            text={result.content}
            idPrefix="kb-study"
            {...(onOpenCitation ? { onCitationClick: onOpenCitation } : {})}
          />
          {result.citations && result.citations.length > 0
            ? renderCitations(result.citations, "result", onOpenCitation)
            : null}
          <p className={kbReader.studyNotice}>{result.notice}</p>
        </div>
      ) : null}
    </section>
  );
}
