/**
 * 设置页「反馈入口」卡片：提交知识治理反馈（只保存说明哈希，不回显原文）、历史记录与 GitHub Issues 外链。
 * 边界：仅提交 kind/targetId/note（哈希由服务端计算并只返回 16 位前缀用于展示）；不修改任何页面内容。
 * 质量属性：FR-31、SEC-03、REL-05、RD-04、MNT-01。
 */
import { useState, type FormEvent } from "react";
import type {
  FeedbackListDto,
  FeedbackRecordDto,
  FeedbackRequestDto,
  FeedbackResultDto,
} from "../../shared/dto";
import { MAX_FEEDBACK_NOTE_CHARS, MAX_FEEDBACK_TARGET_CHARS } from "../../shared/settings";
import { PROJECT_LINKS } from "../../shared/project-info";
import type { MutationOutcome } from "../workbench-utils";
import { formatLocalTime } from "../workbench-utils";
import styles from "../workbench.module.css";
import chrome from "./chrome.module.css";
import panel from "./console-panel.module.css";
import { ErrorBox, type ErrorInfo } from "./ErrorBox";
import { Icon } from "./Icon";
import settingsPanel from "./settings-panel.module.css";
import { FEEDBACK_KIND_OPTIONS, charLen, type InlineMessage } from "./settings-panel-shared";

export interface FeedbackCardProps {
  onSubmitFeedback: (input: FeedbackRequestDto) => Promise<MutationOutcome<FeedbackResultDto>>;
  history?: FeedbackListDto | null;
  historyErr?: ErrorInfo | null;
  historyLoading?: boolean;
  onRefreshHistory?: () => void;
}

function isSameRecord(a: FeedbackRecordDto, b: FeedbackRecordDto): boolean {
  return (
    a.kind === b.kind &&
    a.targetId === b.targetId &&
    a.noteHash === b.noteHash &&
    a.createdAt === b.createdAt
  );
}

export function FeedbackCard({
  onSubmitFeedback,
  history = null,
  historyErr = null,
  historyLoading = false,
  onRefreshHistory,
}: FeedbackCardProps) {
  const [fbKind, setFbKind] = useState<FeedbackRequestDto["kind"]>("wrong");
  const [fbTarget, setFbTarget] = useState("");
  const [fbNote, setFbNote] = useState("");
  const [fbBusy, setFbBusy] = useState(false);
  const [fbMsg, setFbMsg] = useState<InlineMessage>(null);
  const [fbResult, setFbResult] = useState<FeedbackResultDto | null>(null);

  const handleFeedback = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (fbBusy) return;
    const target = fbTarget.trim();
    const note = fbNote.trim();
    if (!target || charLen(target) > MAX_FEEDBACK_TARGET_CHARS) {
      setFbMsg({
        kind: "err",
        text: `目标 ID 需为 1–${MAX_FEEDBACK_TARGET_CHARS} 个字符`,
        fix: "填写 traceId、docId#chunkId 或 pageId",
      });
      return;
    }
    if (charLen(note) > MAX_FEEDBACK_NOTE_CHARS) {
      setFbMsg({
        kind: "err",
        text: `说明不能超过 ${MAX_FEEDBACK_NOTE_CHARS} 个字符`,
        fix: "精简说明后重试",
      });
      return;
    }
    setFbBusy(true);
    setFbMsg(null);
    const outcome = await onSubmitFeedback({
      kind: fbKind,
      targetId: target,
      ...(note ? { note } : {}),
    });
    if (outcome.ok) {
      setFbResult(outcome.value);
      setFbNote("");
      setFbMsg({ kind: "ok", text: "反馈已记录到本地观测账本（仅保存说明哈希）。" });
    } else {
      setFbMsg({ kind: "err", text: outcome.err.text, fix: outcome.err.fix });
    }
    setFbBusy(false);
  };

  const baseHistoryItems = history?.items ?? [];
  const historyItems =
    fbResult !== null && !baseHistoryItems.some((item) => isSameRecord(item, fbResult))
      ? [fbResult, ...baseHistoryItems].slice(0, 10)
      : baseHistoryItems;
  return (
    <section className={settingsPanel.card} aria-label="反馈入口">
      <div className={settingsPanel.cardHead}>
        <div>
          <h4 className={settingsPanel.cardTitle}>反馈入口</h4>
          <p className={settingsPanel.cardHint}>
            对某条检索、召回或页面结果纠偏：记录类型、目标 ID
            与说明哈希，用于后续治理与观测，不会修改页面。
          </p>
        </div>
        <span className={panel.codeChip}>仅保存哈希</span>
      </div>
      <form className={settingsPanel.feedbackForm} onSubmit={(e) => void handleFeedback(e)}>
        <div className={settingsPanel.formRow}>
          <label className={settingsPanel.field}>
            <span className={settingsPanel.label}>反馈类型</span>
            <select
              className={panel.select}
              value={fbKind}
              disabled={fbBusy}
              onChange={(e) => setFbKind(e.target.value as FeedbackRequestDto["kind"])}
            >
              {FEEDBACK_KIND_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </label>
          <label className={settingsPanel.field}>
            <span className={settingsPanel.label}>目标 ID</span>
            <input
              className={panel.input}
              type="text"
              value={fbTarget}
              maxLength={MAX_FEEDBACK_TARGET_CHARS}
              autoComplete="off"
              spellCheck={false}
              placeholder="traceId、docId#chunkId 或 pageId"
              disabled={fbBusy}
              onChange={(e) => {
                setFbTarget(e.target.value);
                setFbMsg(null);
              }}
            />
            <span className={settingsPanel.fieldHint}>
              {charLen(fbTarget.trim())}/{MAX_FEEDBACK_TARGET_CHARS} 字符
            </span>
          </label>
        </div>
        <label className={settingsPanel.field}>
          <span className={settingsPanel.label}>补充说明（可选，仅保存哈希）</span>
          <textarea
            className={panel.textarea}
            rows={3}
            value={fbNote}
            maxLength={MAX_FEEDBACK_NOTE_CHARS}
            placeholder="描述哪里不准确或缺少什么；原文不会离开当前提交，仅保存哈希用于去重与统计。"
            disabled={fbBusy}
            onChange={(e) => {
              setFbNote(e.target.value);
              setFbMsg(null);
            }}
          />
          <span className={settingsPanel.fieldHint}>
            {charLen(fbNote.trim())}/{MAX_FEEDBACK_NOTE_CHARS} 字符
          </span>
        </label>
        <div className={settingsPanel.formActions}>
          <button
            type="submit"
            className={chrome.buttonPrimary}
            disabled={fbBusy || fbTarget.trim() === ""}
          >
            <Icon name="feedback" size={13} />
            <span>{fbBusy ? "提交中…" : "提交反馈"}</span>
          </button>
          <a
            className={settingsPanel.linkButton}
            href={PROJECT_LINKS.issues}
            target="_blank"
            rel="noreferrer noopener"
          >
            <Icon name="feedback" size={13} />
            <span>在 GitHub 提交问题</span>
          </a>
          {fbMsg ? (
            <span
              className={fbMsg.kind === "ok" ? settingsPanel.inlineOk : settingsPanel.inlineErr}
              role={fbMsg.kind === "err" ? "alert" : "status"}
            >
              {fbMsg.text}
              {fbMsg.fix ? `（${fbMsg.fix}）` : ""}
            </span>
          ) : null}
        </div>
      </form>

      <div className={settingsPanel.feedbackHistory}>
        <div className={settingsPanel.subHead}>
          <h5 className={settingsPanel.subTitle}>反馈记录</h5>
          <div className={settingsPanel.headActions}>
            <span className={styles.subtle}>
              {historyLoading
                ? "加载中…"
                : history !== null || fbResult !== null
                  ? `最近 ${historyItems.length} 条 · 当前宿主进程内`
                  : "尚未加载"}
            </span>
            {onRefreshHistory ? (
              <button
                type="button"
                className={chrome.button}
                onClick={onRefreshHistory}
                disabled={fbBusy || historyLoading}
              >
                <Icon name="refresh" size={13} />
                <span>刷新记录</span>
              </button>
            ) : null}
          </div>
        </div>
        <span className={settingsPanel.fieldHint}>
          反馈记录保存在当前宿主进程内（最多 500
          条，重启清空）；说明原文不落盘、不回显，仅保存哈希。需要长期跟踪的问题请通过 GitHub Issues
          提交。
        </span>
        {historyErr ? (
          <ErrorBox err={historyErr} {...(onRefreshHistory ? { onRetry: onRefreshHistory } : {})} />
        ) : null}
        {!historyErr && history === null && historyLoading ? (
          <div className={settingsPanel.customKbEmpty}>加载反馈记录中…</div>
        ) : null}
        {historyItems.length === 0 && (history !== null || fbResult !== null) ? (
          <div className={settingsPanel.customKbEmpty}>尚无反馈记录。</div>
        ) : null}
        {historyItems.length > 0 ? (
          <ul className={settingsPanel.feedbackList} aria-label="最近反馈记录">
            {historyItems.map((rec, index) => {
              const latest = fbResult !== null && isSameRecord(rec, fbResult);
              return (
                <li
                  key={`${rec.createdAt}-${rec.targetId}-${rec.noteHash}-${String(index)}`}
                  className={settingsPanel.feedbackItem}
                >
                  <div className={settingsPanel.feedbackItemHead}>
                    <span className={panel.badge}>{rec.kind}</span>
                    <span className={styles.subtle}>
                      {formatLocalTime(rec.createdAt)}
                      {latest ? " · 本次提交" : ""}
                    </span>
                  </div>
                  <span className={panel.codeChip}>{rec.targetId}</span>
                  <span className={settingsPanel.feedbackNoteHash}>
                    noteHash {rec.noteHash.slice(0, 16)}…
                  </span>
                </li>
              );
            })}
          </ul>
        ) : null}
      </div>
    </section>
  );
}
