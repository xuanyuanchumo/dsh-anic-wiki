/**
 * 编译预览请求体校验（L0 纯函数）：白名单键、docId/chunkIds 关系、摘要/标题/列表上限与页面 ID 字符集。
 * 边界：不访问存储/宿主、不抛异常；Host 路由与 Client API 共用同一口径。
 * 失败模式：非法输入返回 { ok:false }，不静默截断。
 * 质量属性：FR-58、SEC-06、COMPAT-02、MNT-01。
 */
import {
  DOC_ID_RE,
  KB_ID_RE,
  PAGE_ID_RE,
  isNum,
  isObj,
  isOptionalStringList,
  isStr,
  isValidText,
  onlyKeys,
} from "./dto-primitives";

/** 通用校验结果：成功时携带白名单投影值。 */
export interface ValidationResult<T> {
  ok: boolean;
  value?: T;
}

/** 编译预览请求 DTO（Host 路由与 Client API 共用）。 */
export interface CompilePreviewRequestDto {
  kb?: string;
  docId?: string;
  chunkIds?: number[];
  summary?: string;
  title?: string;
  type?: string;
  tags?: string[];
  aliases?: string[];
  relatedPageIds?: string[];
}

/** 编译预览草稿投影 DTO。 */
export interface CompilePreviewDraftDto {
  pageId: string;
  title: string;
  type: string;
  summary: string;
  bodyPreview: string;
  bodyTruncated: boolean;
  tags: string[];
  aliases: string[];
  relatedPageIds: string[];
  sources: string[];
}

/** 编译预览校验问题 DTO。 */
export interface CompilePreviewIssueDto {
  errorType: string;
  pageId: string;
  detail: string;
}

/** 编译预览响应 DTO。 */
export interface CompilePreviewDto {
  ok: boolean;
  draft: CompilePreviewDraftDto | null;
  errors: CompilePreviewIssueDto[];
  degraded: string[];
}

/** 校验编译预览请求：docId/summary 至少一项；chunkIds 仅与 docId 同用；未知键一律拒绝。 */
export function validateCompilePreviewRequest(
  raw: unknown,
): ValidationResult<CompilePreviewRequestDto> {
  if (!isObj(raw)) return { ok: false };
  const allowed = [
    "kb",
    "docId",
    "chunkIds",
    "summary",
    "title",
    "type",
    "tags",
    "aliases",
    "relatedPageIds",
  ] as const;
  if (!onlyKeys(raw, allowed)) return { ok: false };
  const value: CompilePreviewRequestDto = {};
  if (raw.kb !== undefined) {
    if (!isStr(raw.kb) || !KB_ID_RE.test(raw.kb.trim())) return { ok: false };
    value.kb = raw.kb.trim();
  }
  if (raw.docId !== undefined) {
    if (!isStr(raw.docId) || !DOC_ID_RE.test(raw.docId.trim())) return { ok: false };
    value.docId = raw.docId.trim();
  }
  if (raw.chunkIds !== undefined) {
    if (!Array.isArray(raw.chunkIds) || raw.chunkIds.length < 1 || raw.chunkIds.length > 12) {
      return { ok: false };
    }
    const ids: number[] = [];
    for (const id of raw.chunkIds) {
      if (!isNum(id) || !Number.isInteger(id) || id < 0 || id > 999_999_999) return { ok: false };
      if (!ids.includes(id)) ids.push(id);
    }
    value.chunkIds = ids;
  }
  if (value.chunkIds && !value.docId) return { ok: false };
  if (raw.summary !== undefined) {
    if (!isValidText(raw.summary, 1, 4000)) return { ok: false };
    value.summary = raw.summary.trim();
  }
  if (!value.docId && !value.summary) return { ok: false };
  if (raw.title !== undefined) {
    if (!isValidText(raw.title, 1, 80)) return { ok: false };
    value.title = raw.title.trim();
  }
  if (raw.type !== undefined) {
    if (!isStr(raw.type) || !/^[a-z][a-z0-9_-]{0,31}$/.test(raw.type)) return { ok: false };
    value.type = raw.type;
  }
  if (!isOptionalStringList(raw.tags, 20, 80)) return { ok: false };
  if (raw.tags !== undefined)
    value.tags = (raw.tags as string[]).map((s) => s.trim()).filter(Boolean);
  if (!isOptionalStringList(raw.aliases, 20, 80)) return { ok: false };
  if (raw.aliases !== undefined) {
    value.aliases = (raw.aliases as string[]).map((s) => s.trim()).filter(Boolean);
  }
  if (!isOptionalStringList(raw.relatedPageIds, 5, 64)) return { ok: false };
  if (raw.relatedPageIds !== undefined) {
    const ids = (raw.relatedPageIds as string[]).map((s) => s.trim());
    if (ids.some((id) => id !== "" && !PAGE_ID_RE.test(id))) return { ok: false };
    value.relatedPageIds = ids.filter(Boolean);
  }
  return { ok: true, value };
}
