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
import { inferLegacyKnowledgeBaseId, KB_ID_PATTERN } from "../shared/knowledge-bases";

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
}

export interface ValidateOptions {
  allPageIds?: string[];
  indexContent?: string;
  currentSha256?: string | null;
  baseSha256?: string | null;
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

/** 生成页面 Markdown（供校验与提交一致性）。 */
export function renderPageMarkdown(draft: PageDraftInput, nowIso: string): string {
  const data: Record<string, unknown> = {
    pageId: draft.pageId,
    kb: draft.kbId ?? inferLegacyKnowledgeBaseId(draft.type),
    type: draft.type,
    title: draft.title,
    aliases: draft.aliases ?? [],
    tags: draft.tags ?? [],
    summary: draft.summary ?? "",
    sources: draft.sources,
    updated: nowIso,
    contentHash: sha256Hex(draft.body),
    schemaVersion: 1,
  };
  return serializeFrontmatter(data, draft.body, [
    "pageId",
    "kb",
    "type",
    "title",
    "aliases",
    "tags",
    "summary",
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
  const known = new Set(options.allPageIds ?? []);
  known.add(pageId);
  for (const target of extractWikilinks(draft.body)) {
    if (!known.has(target)) issues.push(issue("dangling_link", pageId, `链接目标不存在 ${target}`));
  }
  for (const src of draft.sources) {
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
  if (
    options.indexContent !== undefined &&
    needsSections &&
    !options.indexContent.includes(`[[${pageId}]]`)
  ) {
    issues.push(issue("index_inconsistent", pageId, "index.md 缺少该页面条目"));
  }
  return issues;
}
