/**
 * 学习辅助（POST /kb/study）共享契约校验：请求白名单、长度边界、多轮历史预算与响应守卫。
 * 边界：纯共享层，无 Node/DOM 依赖；不访问存储；不包含知识库内容。
 * 失败模式：非法输入返回 { ok:false, reason }，不抛异常。
 * 质量属性：FR-41、SEC-03、SEC-06、MNT-01。
 */
import type {
  KnowledgeBaseStudyAction,
  KnowledgeBaseStudyCitationDto,
  KnowledgeBaseStudyHistoryTurn,
  KnowledgeBaseStudyRequestDto,
  KnowledgeBaseStudyResultDto,
  KnowledgeBaseStudyTarget,
} from "./dto";

export const KB_STUDY_ACTIONS: readonly KnowledgeBaseStudyAction[] = ["summary", "quiz", "explain"];
export const MAX_STUDY_QUESTION_CHARS = 500;
export const MAX_STUDY_CONTENT_CHARS = 8000;
export const DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE = 3;
export const MAX_DOCUMENT_CHUNK_PAGE_SIZE = 10;
/** 多轮追问上限（仍不落盘）：最多保留最近 4 轮，单轮回答与总字符均有硬预算。 */
export const MAX_STUDY_HISTORY_TURNS = 4;
export const MAX_STUDY_HISTORY_ANSWER_CHARS = 600;
export const MAX_STUDY_HISTORY_TOTAL_CHARS = 1600;
export const KB_STUDY_NOTICE = "AI 生成内容，仅供学习参考；请结合原文核验。";

export type StudyValidation<T> = { ok: true; value: T } | { ok: false; reason: string };

const KB_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
const DOC_ID_RE = /^[a-f0-9]{16}$/;
// eslint-disable-next-line no-control-regex -- 拒绝问题中的控制字符
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex -- 历史回答允许换行与制表符，拒绝其余控制字符
const ANSWER_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function ownKeysWithin(raw: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(raw).every((key) => allowed.includes(key));
}

function codepointLength(text: string): number {
  return Array.from(text).length;
}

function clipCodepoints(text: string, maxChars: number): string {
  const chars = Array.from(text);
  return chars.length <= maxChars ? text : chars.slice(0, Math.max(0, maxChars)).join("");
}

/** 校验多轮追问历史：仅白名单字段，单轮长度与总预算双重约束，按时间顺序返回规范化副本。 */
export function validateStudyHistory(
  raw: unknown,
): StudyValidation<KnowledgeBaseStudyHistoryTurn[]> {
  if (!Array.isArray(raw)) return { ok: false, reason: "invalid_history" };
  if (raw.length > MAX_STUDY_HISTORY_TURNS) return { ok: false, reason: "invalid_history" };
  const turns: KnowledgeBaseStudyHistoryTurn[] = [];
  let total = 0;
  for (const item of raw) {
    if (!isObj(item) || !ownKeysWithin(item, ["question", "answer"])) {
      return { ok: false, reason: "invalid_history" };
    }
    if (typeof item.question !== "string" || typeof item.answer !== "string") {
      return { ok: false, reason: "invalid_history" };
    }
    const question = item.question.trim();
    const answer = item.answer.replace(/\r\n?/g, "\n").trim();
    if (
      !question ||
      CONTROL_RE.test(question) ||
      codepointLength(question) > MAX_STUDY_QUESTION_CHARS
    ) {
      return { ok: false, reason: "invalid_history" };
    }
    if (
      !answer ||
      ANSWER_CONTROL_RE.test(answer) ||
      codepointLength(answer) > MAX_STUDY_HISTORY_ANSWER_CHARS
    ) {
      return { ok: false, reason: "invalid_history" };
    }
    total += codepointLength(question) + codepointLength(answer);
    turns.push({ question, answer });
  }
  if (total > MAX_STUDY_HISTORY_TOTAL_CHARS) return { ok: false, reason: "history_too_long" };
  return { ok: true, value: turns };
}

/**
 * 客户端/调用方构造合法的多轮历史：取最近 4 轮，单轮裁剪并满足总字符预算。
 * 返回结果保证可通过 validateStudyHistory（空历史返回空数组）。
 */
export function buildStudyHistory(
  turns: readonly { question: string; answer: string }[] | undefined,
): KnowledgeBaseStudyHistoryTurn[] {
  if (!Array.isArray(turns) || turns.length === 0) return [];
  const out: KnowledgeBaseStudyHistoryTurn[] = [];
  let used = 0;
  const recent = turns.slice(-MAX_STUDY_HISTORY_TURNS);
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const turn = recent[i];
    if (!turn) continue;
    const question = clipCodepoints(
      String(turn.question ?? "")
        .replace(CONTROL_RE, " ")
        .trim(),
      MAX_STUDY_QUESTION_CHARS,
    );
    let answer = clipCodepoints(
      String(turn.answer ?? "")
        .replace(/\r\n?/g, "\n")
        .replace(ANSWER_CONTROL_RE, "")
        .trim(),
      MAX_STUDY_HISTORY_ANSWER_CHARS,
    );
    if (!question || !answer) continue;
    const remaining = MAX_STUDY_HISTORY_TOTAL_CHARS - used;
    const qLen = codepointLength(question);
    if (remaining - qLen < 32) break;
    const aLen = codepointLength(answer);
    if (qLen + aLen > remaining) answer = clipCodepoints(answer, remaining - qLen);
    used += qLen + codepointLength(answer);
    out.unshift({ question, answer });
  }
  return out;
}

/** 校验并归一化学习辅助请求：按 targetType 只允许对应 ID 字段，阻止未知字段夹带。 */
export function validateKnowledgeBaseStudyRequest(
  raw: unknown,
): StudyValidation<KnowledgeBaseStudyRequestDto> {
  if (!isObj(raw)) return { ok: false, reason: "invalid_body" };
  const targetType = raw.targetType;
  if (targetType !== "page" && targetType !== "document") {
    return { ok: false, reason: "invalid_target" };
  }
  const allowed =
    targetType === "page"
      ? ["targetType", "kbId", "pageId", "action", "question", "history"]
      : ["targetType", "kbId", "docId", "action", "question", "history"];
  if (!ownKeysWithin(raw, allowed)) return { ok: false, reason: "unknown_field" };
  const kbId = typeof raw.kbId === "string" ? raw.kbId.trim().toLowerCase() : "";
  if (!KB_ID_RE.test(kbId)) return { ok: false, reason: "invalid_kb_id" };
  const action = raw.action;
  if (
    typeof action !== "string" ||
    !KB_STUDY_ACTIONS.includes(action as KnowledgeBaseStudyAction)
  ) {
    return { ok: false, reason: "invalid_action" };
  }
  let targetId: string;
  if (targetType === "page") {
    targetId = typeof raw.pageId === "string" ? raw.pageId.trim() : "";
    if (!PAGE_ID_RE.test(targetId)) return { ok: false, reason: "invalid_page_id" };
  } else {
    targetId = typeof raw.docId === "string" ? raw.docId.trim().toLowerCase() : "";
    if (!DOC_ID_RE.test(targetId)) return { ok: false, reason: "invalid_doc_id" };
  }
  let question: string | undefined;
  if (raw.question !== undefined) {
    if (typeof raw.question !== "string") return { ok: false, reason: "invalid_question" };
    const trimmed = raw.question.trim();
    if (
      trimmed &&
      (CONTROL_RE.test(trimmed) || Array.from(trimmed).length > MAX_STUDY_QUESTION_CHARS)
    ) {
      return { ok: false, reason: "invalid_question" };
    }
    if (action === "explain" && !trimmed) return { ok: false, reason: "question_required" };
    if (action !== "explain" && trimmed) return { ok: false, reason: "unexpected_question" };
    if (trimmed) question = trimmed;
  } else if (action === "explain") {
    return { ok: false, reason: "question_required" };
  }
  let history: KnowledgeBaseStudyHistoryTurn[] | undefined;
  if (raw.history !== undefined) {
    if (action !== "explain") return { ok: false, reason: "unexpected_history" };
    const checked = validateStudyHistory(raw.history);
    if (!checked.ok) return { ok: false, reason: checked.reason };
    if (checked.value.length > 0) history = checked.value;
  }
  return {
    ok: true,
    value: {
      targetType: targetType as KnowledgeBaseStudyTarget,
      kbId,
      ...(targetType === "page" ? { pageId: targetId } : { docId: targetId }),
      action: action as KnowledgeBaseStudyAction,
      ...(question ? { question } : {}),
      ...(history ? { history } : {}),
    },
  };
}

function isStudyAction(value: unknown): value is KnowledgeBaseStudyAction {
  return typeof value === "string" && KB_STUDY_ACTIONS.includes(value as KnowledgeBaseStudyAction);
}

function isStudyCitation(value: unknown): value is KnowledgeBaseStudyCitationDto {
  if (!isObj(value)) return false;
  return (
    typeof value.docId === "string" &&
    DOC_ID_RE.test(value.docId) &&
    typeof value.chunkId === "number" &&
    Number.isInteger(value.chunkId) &&
    value.chunkId >= 0 &&
    value.chunkId <= 999_999_999 &&
    typeof value.label === "string" &&
    value.label.length > 0 &&
    value.label.length <= 200
  );
}

export function isKnowledgeBaseStudyResultDto(v: unknown): v is KnowledgeBaseStudyResultDto {
  if (!isObj(v)) return false;
  const targetType = v.targetType;
  if (targetType !== "page" && targetType !== "document") return false;
  const baseOk =
    typeof v.kbId === "string" &&
    typeof v.targetId === "string" &&
    typeof v.title === "string" &&
    isStudyAction(v.action) &&
    typeof v.content === "string" &&
    typeof v.provider === "string" &&
    typeof v.model === "string" &&
    typeof v.generatedAt === "string" &&
    typeof v.notice === "string" &&
    Array.isArray(v.degraded) &&
    v.degraded.every((item) => typeof item === "string");
  if (!baseOk) return false;
  if (v.citations !== undefined) {
    if (!Array.isArray(v.citations) || !v.citations.every(isStudyCitation)) return false;
  }
  if (v.historyUsed !== undefined) {
    if (
      typeof v.historyUsed !== "number" ||
      !Number.isInteger(v.historyUsed) ||
      v.historyUsed < 0 ||
      v.historyUsed > MAX_STUDY_HISTORY_TURNS
    ) {
      return false;
    }
  }
  return true;
}
