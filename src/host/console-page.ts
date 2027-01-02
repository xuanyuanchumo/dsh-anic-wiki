/**
 * 知识库只读页面投影：白名单字段裁剪、正文规范化/截断、类型归一。
 * 边界：不访问存储/网络；不返回 sourcePath 等本地路径；仅用于 UI 只读视图。
 * 质量属性：FR-28、FR-29、SEC-03、MNT-01。
 */
import type { AppliesTo } from "../shared/applicability";
import type { KnowledgeBasePageDetailDto, PageTypeDto } from "../shared/dto";
import { PAGE_TYPE_SET } from "../shared/page-types";

export const MAX_TITLE_CHARS = 200;
export const MAX_SUMMARY_CHARS = 300;
export const MAX_NAME_CHARS = 200;
export const MAX_PAGE_BODY_CHARS = 20_000;
const MAX_META_ITEMS = 50;
const MAX_META_ITEM_CHARS = 200;
export const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
/** 页面类型集合：派生于 shared/page-types 的唯一清单，禁止本地复制。 */
const PAGE_TYPES = PAGE_TYPE_SET;

/** 裁剪单行文本：控制字符替换为空格，按 Unicode 码点上限截断（不切分代理对）。 */
export function clipText(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 0;
  if (limit === 0) return "";
  let out = "";
  let count = 0;
  for (const ch of value) {
    if (count >= limit) break;
    const code = ch.codePointAt(0) ?? 0;
    const isControl =
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;
    out += isControl ? " " : ch;
    count += 1;
  }
  return out.trim();
}

export function asPageType(value: unknown): PageTypeDto {
  return typeof value === "string" && PAGE_TYPES.has(value as PageTypeDto)
    ? (value as PageTypeDto)
    : "other";
}

/** 裁剪页面正文：保留换行/制表符，其他控制字符替换为空格；按 Unicode 码点上限截断（不切分代理对）。 */
export function clipBody(value: unknown, max: number): { text: string; truncated: boolean } {
  if (typeof value !== "string") return { text: "", truncated: false };
  const limit = Number.isFinite(max) ? Math.max(0, Math.floor(max)) : 0;
  let out = "";
  let count = 0;
  let truncated = false;
  for (const ch of value) {
    if (count >= limit) {
      truncated = true;
      break;
    }
    const code = ch.codePointAt(0) ?? 0;
    const isControl =
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;
    out += isControl ? " " : ch;
    count += 1;
  }
  return { text: out.replace(/\r\n?/g, "\n"), truncated };
}

function clipMetaList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (out.length >= MAX_META_ITEMS) break;
    const text = clipText(item, MAX_META_ITEM_CHARS);
    if (text) out.push(text);
  }
  return out;
}

function projectAppliesTo(value: unknown): AppliesTo | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const src = value as Record<string, unknown>;
  const out: AppliesTo = {};
  for (const key of ["language", "versionRange", "environment"] as const) {
    const text = clipText(src[key], 64);
    if (text) out[key] = text;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 将 Wiki 页面记录投影为只读 DTO（不包含 sourcePath/sha256 等内部字段）。 */
export function projectPageDetail(
  page: Record<string, unknown>,
  kbId: string,
  requestedPageId: string,
  degraded: readonly string[],
): KnowledgeBasePageDetailDto {
  const { text: body, truncated: bodyTruncated } = clipBody(page.body, MAX_PAGE_BODY_CHARS);
  const appliesTo = projectAppliesTo(page.appliesTo);
  const validFrom = clipText(page.validFrom, 40);
  const validUntil = clipText(page.validUntil, 40);
  const supersededBy = clipText(page.supersededBy, 64);
  return {
    kbId,
    pageId: clipText(page.pageId, 200) || requestedPageId,
    title: clipText(page.title, MAX_TITLE_CHARS) || requestedPageId,
    type: asPageType(page.type),
    summary: clipText(page.summary, MAX_SUMMARY_CHARS),
    tags: clipMetaList(page.tags),
    aliases: clipMetaList(page.aliases),
    updated: clipText(page.updated, 64),
    sources: clipMetaList(page.sources),
    body,
    bodyTruncated,
    degraded: Array.from(new Set(degraded)),
    ...(appliesTo ? { appliesTo } : {}),
    ...(validFrom ? { validFrom } : {}),
    ...(validUntil ? { validUntil } : {}),
    ...(supersededBy ? { supersededBy } : {}),
    ...(page.archived === true ? { archived: true } : {}),
  };
}
