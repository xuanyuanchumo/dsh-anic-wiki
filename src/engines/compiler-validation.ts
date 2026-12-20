/**
 * 页面 Markdown 渲染与 5 类确定性校验器（数学模型 §9.1）。
 * 职责：renderPageMarkdown / validatePageDraft；返回全部校验问题，不提前短路。
 * 边界：纯函数；不写 Vault、不调用 LLM、不访问宿主。
 * 失败模式：校验不通过返回问题列表，由编译/发布层决定是否落 Error Book。
 * 质量属性：FR-13/15/16、UP-07、REL-04、SEC-06。
 */
import type { PageRecord } from "../contracts/ports";
import { MAX_PAGE_BYTES } from "../contracts/constants";
import { sha256Hex } from "../core/hash";
import { extractWikilinks } from "../core/graph";
import { serializeFrontmatter } from "../core/frontmatter";
import { hasControlChars } from "../core/sanitize";
import { errorIdOf } from "../stores/errorbook-store";
import {
  inferLegacyKnowledgeBaseId,
  KB_ID_PATTERN,
  normalizeKnowledgeBaseId,
} from "../shared/knowledge-bases";
import {
  normalizeIsoTimestamp,
  validateAppliesTo,
  type ApplicabilityFields,
} from "../shared/applicability";

export const PAGE_TYPES = [
  "entity",
  "concept",
  "comparison",
  "project",
  "query",
  "daily",
  "other",
] as const;
const REF_RE = /^[a-f0-9]{16}#[0-9]+(?:@[a-f0-9]{16})?$/;
/** 会话复盘来源引用：只含会话 ID 的 16 位哈希，不暴露原始会话 ID，也不依赖证据索引。 */
const SESSION_REF_RE = /^session:[a-f0-9]{16}$/;
const WIKILINK_REF_RE = /^\[\[([a-z0-9][a-z0-9-_]{0,63})\]\]$/;
const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

export interface ValidationIssue {
  errorType:
    | "incomplete_page"
    | "dangling_link"
    | "malformed_ref"
    | "unseen_overwrite"
    | "index_inconsistent"
    | "stale_source";
  pageId: string;
  detail: string;
  errorId: string;
}

export interface PageDraftInput {
  pageId: string;
  title: string;
  type: PageRecord["type"];
  aliases?: string[];
  tags?: string[];
  summary?: string;
  body: string;
  sources: string[];
  kbId?: string;
  appliesTo?: PageRecord["appliesTo"];
  validFrom?: string;
  validUntil?: string;
  supersededBy?: string;
}

export interface ValidateOptions {
  allPageIds?: string[];
  indexContent?: string;
  currentSha256?: string | null;
  baseSha256?: string | null;
  /** 更新目标页面已有来源；提案 sources 必须全部覆盖，否则报 unseen_overwrite。 */
  existingSources?: string[];
  checkSource?: (
    docId: string,
    chunkId: number,
    expectedHash?: string,
  ) => Promise<boolean> | boolean;
}

function issue(
  errorType: ValidationIssue["errorType"],
  pageId: string,
  detail: string,
): ValidationIssue {
  return { errorType, pageId, detail, errorId: errorIdOf(errorType, pageId, detail) };
}

export { issue as makeValidationIssue };

function validateApplicabilityFields(
  fields: ApplicabilityFields,
  pageId: string,
  knownIds?: Set<string>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (fields.appliesTo !== undefined) {
    const check = validateAppliesTo(fields.appliesTo);
    if (!check.ok) {
      issues.push(
        issue(
          "malformed_ref",
          pageId,
          check.errors[0] ?? "appliesTo 非法（需 language/versionRange/environment）",
        ),
      );
    }
  }
  let fromMs: number | undefined;
  let untilMs: number | undefined;
  if (fields.validFrom !== undefined) {
    const norm = normalizeIsoTimestamp(fields.validFrom);
    if (!norm) issues.push(issue("malformed_ref", pageId, "validFrom 非 ISO 日期/时间"));
    else fromMs = Date.parse(norm);
  }
  if (fields.validUntil !== undefined) {
    const norm = normalizeIsoTimestamp(fields.validUntil);
    if (!norm) issues.push(issue("malformed_ref", pageId, "validUntil 非 ISO 日期/时间"));
    else untilMs = Date.parse(norm);
  }
  if (fromMs !== undefined && untilMs !== undefined && fromMs >= untilMs) {
    issues.push(issue("malformed_ref", pageId, "validFrom 必须早于 validUntil"));
  }
  if (fields.supersededBy !== undefined) {
    if (typeof fields.supersededBy !== "string" || !PAGE_ID_RE.test(fields.supersededBy)) {
      issues.push(issue("malformed_ref", pageId, "supersededBy 非合法页面 ID"));
    } else if (fields.supersededBy === pageId) {
      issues.push(issue("malformed_ref", pageId, "supersededBy 不能指向自身"));
    } else if (knownIds && !knownIds.has(fields.supersededBy)) {
      issues.push(issue("dangling_link", pageId, `supersededBy 目标不存在 ${fields.supersededBy}`));
    }
  }
  return issues;
}

const CONTENT_HASH_RE = /^[a-f0-9]{64}$/;

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

export interface PageFrontmatterInput {
  data: Record<string, unknown>;
  /** 记录解析后的页面 ID（与文件名一致时用于错误定位）。 */
  pageId: string;
  /** 文件名推导的页面 ID（缺省不校验一致性）。 */
  filePageId?: string;
  /** 正文（仅用于错误定位；contentHash 一致性由 lint 单独校验）。 */
  body: string;
}

/**
 * P1 frontmatter 完整性校验：针对原始 frontmatter 数据（而非归一化后的 PageRecord），
 * 检出 VaultFsStore 兜底会被掩盖的缺失/非法字段、pageId 与文件名不一致等问题。
 * 兼容旧页面：kb/summary/aliases/tags 允许缺省（按旧规则推断或空值），若提供则类型必须合法。
 */
export function validatePageFrontmatter(input: PageFrontmatterInput): ValidationIssue[] {
  const { data, pageId, filePageId } = input;
  const issues: ValidationIssue[] = [];
  const has = (key: string): boolean => Object.prototype.hasOwnProperty.call(data, key);
  const rawPageId = data.pageId;
  if (typeof rawPageId !== "string" || rawPageId.trim() === "") {
    issues.push(issue("incomplete_page", pageId, "frontmatter 缺少或非法 pageId"));
  } else if (!PAGE_ID_RE.test(rawPageId)) {
    issues.push(issue("malformed_ref", pageId, "frontmatter pageId 非 kebab-case"));
  } else if (filePageId && rawPageId !== filePageId) {
    issues.push(
      issue(
        "malformed_ref",
        pageId,
        `frontmatter pageId 与文件名推导 ID 不一致（${rawPageId} != ${filePageId}）`,
      ),
    );
  }
  if (has("kb") && normalizeKnowledgeBaseId(data.kb) === undefined) {
    issues.push(issue("malformed_ref", pageId, "frontmatter kb 非法"));
  }
  if (typeof data.type !== "string" || !PAGE_TYPES.includes(data.type as PageRecord["type"])) {
    const typeLabel = typeof data.type === "string" ? `：${data.type}` : "";
    issues.push(issue("incomplete_page", pageId, `frontmatter type 缺失或非法${typeLabel}`));
  }
  if (typeof data.title !== "string" || data.title.trim() === "") {
    issues.push(issue("incomplete_page", pageId, "frontmatter title 缺失或为空"));
  } else if (hasControlChars(data.title)) {
    issues.push(issue("incomplete_page", pageId, "frontmatter title 含控制字符或换行"));
  }
  if (has("aliases") && !isStringArray(data.aliases)) {
    issues.push(issue("incomplete_page", pageId, "frontmatter aliases 非字符串数组"));
  }
  if (has("tags") && !isStringArray(data.tags)) {
    issues.push(issue("incomplete_page", pageId, "frontmatter tags 非字符串数组"));
  }
  if (has("summary") && typeof data.summary !== "string") {
    issues.push(issue("incomplete_page", pageId, "frontmatter summary 非字符串"));
  }
  if (!has("sources") || !isStringArray(data.sources)) {
    issues.push(issue("incomplete_page", pageId, "frontmatter sources 缺失或非字符串数组"));
  }
  if (typeof data.updated !== "string" || data.updated.trim() === "") {
    issues.push(issue("incomplete_page", pageId, "frontmatter updated 缺失或非法"));
  }
  if (typeof data.contentHash !== "string" || !CONTENT_HASH_RE.test(data.contentHash)) {
    issues.push(issue("incomplete_page", pageId, "frontmatter contentHash 缺失或非法"));
  }
  if (data.schemaVersion !== 1) {
    issues.push(issue("incomplete_page", pageId, "frontmatter schemaVersion 缺失或非法"));
  }
  issues.push(
    ...validateApplicabilityFields(
      toApplicabilityFields({
        appliesTo: has("appliesTo") ? data.appliesTo : undefined,
        validFrom: has("validFrom") ? data.validFrom : undefined,
        validUntil: has("validUntil") ? data.validUntil : undefined,
        supersededBy: has("supersededBy") ? data.supersededBy : undefined,
      }),
      pageId,
    ),
  );
  return issues;
}

function toApplicabilityFields(src: {
  appliesTo?: unknown;
  validFrom?: unknown;
  validUntil?: unknown;
  supersededBy?: unknown;
}): ApplicabilityFields {
  const out: ApplicabilityFields = {};
  if (src.appliesTo !== undefined)
    out.appliesTo = src.appliesTo as NonNullable<PageRecord["appliesTo"]>;
  if (src.validFrom !== undefined) out.validFrom = src.validFrom as string;
  if (src.validUntil !== undefined) out.validUntil = src.validUntil as string;
  if (src.supersededBy !== undefined) out.supersededBy = src.supersededBy as string;
  return out;
}

/** 生成页面 Markdown（供校验与提交一致性）。 */
export function renderPageMarkdown(draft: PageDraftInput, nowIso: string): string {
  // 与 serializeFrontmatter 的正文归一化保持一致（去前导空行、末尾单换行），确保 contentHash 可复算。
  const body = draft.body.replace(/^\n+/, "").replace(/\n*$/, "\n");
  const data: Record<string, unknown> = {
    pageId: draft.pageId,
    kb: draft.kbId ?? inferLegacyKnowledgeBaseId(draft.type),
    type: draft.type,
    title: draft.title,
    aliases: draft.aliases ?? [],
    tags: draft.tags ?? [],
    summary: draft.summary ?? "",
    ...(draft.appliesTo && Object.keys(draft.appliesTo).length > 0
      ? { appliesTo: draft.appliesTo }
      : {}),
    ...(draft.validFrom ? { validFrom: draft.validFrom } : {}),
    ...(draft.validUntil ? { validUntil: draft.validUntil } : {}),
    ...(draft.supersededBy ? { supersededBy: draft.supersededBy } : {}),
    sources: draft.sources,
    updated: nowIso,
    contentHash: sha256Hex(body),
    schemaVersion: 1,
  };
  return serializeFrontmatter(data, body, [
    "pageId",
    "kb",
    "type",
    "title",
    "aliases",
    "tags",
    "summary",
    "appliesTo",
    "validFrom",
    "validUntil",
    "supersededBy",
    "sources",
    "updated",
    "contentHash",
    "schemaVersion",
  ]);
}

/** 5 类确定性校验；返回全部问题，不提前短路。 */
export async function validatePageDraft(
  draft: PageDraftInput,
  options: ValidateOptions = {},
): Promise<ValidationIssue[]> {
  const issues: ValidationIssue[] = [];
  const pageId = draft.pageId;
  if (!PAGE_ID_RE.test(pageId)) issues.push(issue("malformed_ref", pageId, "pageId 非 kebab-case"));
  if (draft.kbId !== undefined && !KB_ID_PATTERN.test(draft.kbId))
    issues.push(issue("malformed_ref", pageId, "kbId 非法"));
  const known = new Set(options.allPageIds ?? []);
  known.add(pageId);
  issues.push(
    ...validateApplicabilityFields(
      toApplicabilityFields({
        appliesTo: draft.appliesTo,
        validFrom: draft.validFrom,
        validUntil: draft.validUntil,
        supersededBy: draft.supersededBy,
      }),
      pageId,
      known,
    ),
  );
  if (Buffer.byteLength(draft.body, "utf8") > MAX_PAGE_BYTES)
    issues.push(issue("incomplete_page", pageId, "body 超过 256 KiB"));
  const needsSections = draft.type !== "daily" && draft.type !== "query";
  if (!draft.title.trim()) issues.push(issue("incomplete_page", pageId, "title 为空"));
  else if (hasControlChars(draft.title))
    issues.push(issue("incomplete_page", pageId, "title 含控制字符或换行"));
  if (!PAGE_TYPES.includes(draft.type))
    issues.push(issue("incomplete_page", pageId, `未知页面类型 ${String(draft.type)}`));
  if (needsSections) {
    if (draft.sources.length === 0) issues.push(issue("incomplete_page", pageId, "sources 为空"));
    for (const section of ["## Key Facts", "## Related Pages", "## Related Sources"]) {
      if (!draft.body.includes(section))
        issues.push(issue("incomplete_page", pageId, `缺少必需章节 ${section}`));
    }
  }
  for (const target of extractWikilinks(draft.body)) {
    if (!known.has(target)) issues.push(issue("dangling_link", pageId, `链接目标不存在 ${target}`));
  }
  for (const src of draft.sources) {
    if (SESSION_REF_RE.test(src)) continue;
    const wl = WIKILINK_REF_RE.exec(src);
    if (wl) {
      if (!known.has(wl[1] ?? ""))
        issues.push(issue("dangling_link", pageId, `sources 链接目标不存在 ${wl[1] ?? ""}`));
      continue;
    }
    const m = REF_RE.exec(src);
    if (!m) {
      issues.push(issue("malformed_ref", pageId, `来源引用格式非法 ${src.slice(0, 80)}`));
      continue;
    }
    const [docPart, rest] = src.split("#");
    const [chunkPart, hashPart] = (rest ?? "").split("@");
    const docId = docPart ?? "";
    const chunkId = Number(chunkPart);
    if (options.checkSource && !(await options.checkSource(docId, chunkId, hashPart))) {
      issues.push(issue("stale_source", pageId, `来源不存在或已过期 ${docId}#${chunkId}`));
    }
  }
  if (options.baseSha256 !== undefined && options.baseSha256 !== null) {
    if (options.currentSha256 === null || options.currentSha256 === undefined) {
      issues.push(issue("unseen_overwrite", pageId, "更新提案目标页面不存在"));
    } else if (options.currentSha256 !== options.baseSha256) {
      issues.push(issue("unseen_overwrite", pageId, "baseSha256 与当前页面不一致"));
    }
  } else if (options.baseSha256 === null && options.currentSha256) {
    issues.push(issue("unseen_overwrite", pageId, "新建提案与已存在页面冲突"));
  }
  if (options.existingSources && options.existingSources.length > 0) {
    const missing = options.existingSources.filter((src) => !draft.sources.includes(src));
    if (missing.length > 0) {
      issues.push(
        issue(
          "unseen_overwrite",
          pageId,
          `sources 未覆盖目标已有来源 ${missing.slice(0, 3).join(", ")}${missing.length > 3 ? ` 等 ${missing.length} 项` : ""}`,
        ),
      );
    }
  }
  if (
    options.indexContent !== undefined &&
    needsSections &&
    !options.indexContent.includes(`[[${pageId}]]`)
  ) {
    issues.push(issue("index_inconsistent", pageId, "index.md 缺少该页面条目"));
  }
  return issues;
}
