/**
 * 学习辅助（POST /kb/study）共享契约校验：请求白名单、长度边界与响应守卫。
 * 边界：纯共享层，无 Node/DOM 依赖；不访问存储；不包含知识库内容。
 * 失败模式：非法输入返回 { ok:false, reason }，不抛异常。
 * 质量属性：FR-41、SEC-03、SEC-06、MNT-01。
 */
import type {
  KnowledgeBaseStudyAction,
  KnowledgeBaseStudyRequestDto,
  KnowledgeBaseStudyResultDto,
  KnowledgeBaseStudyTarget,
} from "./dto";

export const KB_STUDY_ACTIONS: readonly KnowledgeBaseStudyAction[] = ["summary", "quiz", "explain"];
export const MAX_STUDY_QUESTION_CHARS = 500;
export const MAX_STUDY_CONTENT_CHARS = 8000;
export const DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE = 3;
export const MAX_DOCUMENT_CHUNK_PAGE_SIZE = 10;
export const KB_STUDY_NOTICE = "AI 生成内容，仅供学习参考；请结合原文核验。";

export type StudyValidation<T> = { ok: true; value: T } | { ok: false; reason: string };

const KB_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
const DOC_ID_RE = /^[a-f0-9]{16}$/;
// eslint-disable-next-line no-control-regex -- 拒绝问题中的控制字符
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function ownKeysWithin(raw: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(raw).every((key) => allowed.includes(key));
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
      ? ["targetType", "kbId", "pageId", "action", "question"]
      : ["targetType", "kbId", "docId", "action", "question"];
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
  return {
    ok: true,
    value: {
      targetType: targetType as KnowledgeBaseStudyTarget,
      kbId,
      ...(targetType === "page" ? { pageId: targetId } : { docId: targetId }),
      action: action as KnowledgeBaseStudyAction,
      ...(question ? { question } : {}),
    },
  };
}

function isStudyAction(value: unknown): value is KnowledgeBaseStudyAction {
  return typeof value === "string" && KB_STUDY_ACTIONS.includes(value as KnowledgeBaseStudyAction);
}

export function isKnowledgeBaseStudyResultDto(v: unknown): v is KnowledgeBaseStudyResultDto {
  if (!isObj(v)) return false;
  const targetType = v.targetType;
  if (targetType !== "page" && targetType !== "document") return false;
  return (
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
    v.degraded.every((item) => typeof item === "string")
  );
}
