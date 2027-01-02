/**
 * Vault 页面格式辅助：frontmatter 序列化/解析、页面记录构造、类型目录与遗留索引识别。
 * 边界：纯函数，仅处理内存文本/路径约定；不读写文件系统。
 */
import path from "node:path";
import type { PageRecord } from "../contracts/ports";
import { parseFrontmatter, serializeFrontmatter } from "../core/frontmatter";
import { sha256Hex } from "../core/hash";
import {
  inferLegacyKnowledgeBaseId,
  isDailyFileStem,
  normalizeKnowledgeBaseId,
} from "../shared/knowledge-bases";
import { normalizeIsoTimestamp, validateAppliesTo } from "../shared/applicability";
import { PAGE_TYPES } from "../shared/page-types";

const FM_ORDER = [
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
  "archived",
  "sources",
  "updated",
  "contentHash",
  "schemaVersion",
];
export const TYPE_DIRS: Partial<Record<PageRecord["type"], string>> = {
  entity: "entities",
  concept: "concepts",
  comparison: "comparisons",
  skill: "skills",
  project: "projects",
  query: "queries",
};

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x));
  if (typeof v === "string" && v.trim() !== "") return [v];
  return [];
}

function asType(v: unknown): PageRecord["type"] {
  return (PAGE_TYPES as readonly string[]).includes(String(v))
    ? (v as PageRecord["type"])
    : "other";
}

/** 文件名/标题是否包含 CJK 统一表意文字；用于中文文件名判定与 lint 文件名一致性豁免。 */
export function hasCjkText(value: string): boolean {
  return /[\u3400-\u9fff\uf900-\ufaff]/u.test(value);
}

/** 是否中文（本地化）页面文件名：含 CJK 时逻辑 ID 以 frontmatter pageId 为准，不做 ASCII 推导比对。 */
export function isLocalizedPageFile(file: string): boolean {
  return hasCjkText(path.basename(file, ".md"));
}

/**
 * 由页面标题生成中文文件名主干（逻辑 pageId 仍保持 ASCII kebab-case 作为链接/索引稳定 ID）。
 * 标题不含 CJK 或清洗后为空时回退 pageId，兼容历史 ASCII 文件与英文标题页面。
 */
export function localizedPageStem(title: string, pageId: string): string {
  const normalized = title.normalize("NFC");
  let cleaned = "";
  for (const ch of normalized) {
    if (/[\p{L}\p{N}_-]/u.test(ch)) cleaned += ch;
    else cleaned += "-";
  }
  cleaned = cleaned.replace(/-+/g, "-").replace(/^-+|-+$/g, "");
  if (!cleaned || !hasCjkText(cleaned)) return pageId;
  const chars = Array.from(cleaned).slice(0, 60).join("").replace(/-+$/g, "");
  return chars || pageId;
}

/** 仅由文件名推导的页面 ID（不读取 frontmatter，用于检测 pageId 与文件名不一致）。 */
export function pageIdFromFileName(file: string): string {
  const base = path.basename(file, ".md");
  if (base === "index") return "index";
  if (isDailyFileStem(base)) return `daily-${base}`;
  if (hasCjkText(base)) return "page";
  return (
    base
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "page"
  );
}

export function pageIdFromFile(file: string, data: Record<string, unknown>): string {
  if (typeof data.pageId === "string" && /^[a-z0-9][a-z0-9-_]{0,63}$/.test(data.pageId))
    return data.pageId;
  return pageIdFromFileName(file);
}

export function firstSummary(body: string): string {
  const text = body
    .replace(/^#+\s.*$/gm, "")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, 180);
}

export function pageToMarkdown(
  page: Omit<PageRecord, "sha256">,
  body: string,
  extras: Record<string, unknown> = {},
): string {
  const data: Record<string, unknown> = {
    ...extras,
    pageId: page.pageId,
    kb: page.kbId ?? inferLegacyKnowledgeBaseId(page.type),
    type: page.type,
    title: page.title,
    aliases: page.aliases,
    tags: page.tags,
    summary: page.summary,
    ...(page.appliesTo ? { appliesTo: page.appliesTo } : {}),
    ...(page.validFrom ? { validFrom: page.validFrom } : {}),
    ...(page.validUntil ? { validUntil: page.validUntil } : {}),
    ...(page.supersededBy ? { supersededBy: page.supersededBy } : {}),
    ...(page.archived ? { archived: true } : {}),
    sources: page.sources,
    updated: page.updated,
    contentHash: sha256Hex(body),
    schemaVersion: 1,
  };
  const order = [...FM_ORDER, ...Object.keys(extras).filter((k) => !FM_ORDER.includes(k))];
  return serializeFrontmatter(data, body, order);
}

export function buildPageFromFiles(pageId: string, raw: string): PageRecord {
  const { data, body } = parseFrontmatter(raw);
  const title = typeof data.title === "string" && data.title.trim() !== "" ? data.title : pageId;
  const type = asType(data.type);
  const appliesToCheck = validateAppliesTo(data.appliesTo);
  const validFrom = normalizeIsoTimestamp(data.validFrom);
  const validUntil = normalizeIsoTimestamp(data.validUntil);
  const supersededBy =
    typeof data.supersededBy === "string" && /^[a-z0-9][a-z0-9-_]{0,63}$/.test(data.supersededBy)
      ? data.supersededBy
      : undefined;
  const archived = data.archived === true;
  return {
    pageId,
    kbId: normalizeKnowledgeBaseId(data.kb) ?? inferLegacyKnowledgeBaseId(type),
    title,
    type,
    aliases: asStringArray(data.aliases),
    tags: asStringArray(data.tags),
    summary:
      typeof data.summary === "string" && data.summary !== "" ? data.summary : firstSummary(body),
    body,
    sources: asStringArray(data.sources),
    updated: typeof data.updated === "string" ? data.updated : new Date(0).toISOString(),
    contentHash: typeof data.contentHash === "string" ? data.contentHash : sha256Hex(body),
    sha256: sha256Hex(raw),
    ...(appliesToCheck.ok && appliesToCheck.value ? { appliesTo: appliesToCheck.value } : {}),
    ...(validFrom ? { validFrom } : {}),
    ...(validUntil ? { validUntil } : {}),
    ...(supersededBy ? { supersededBy } : {}),
    ...(archived ? { archived: true } : {}),
  };
}

export function unknownFrontmatter(raw: string): Record<string, unknown> {
  const data = parseFrontmatter(raw).data;
  const extras: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(data)) {
    if (!FM_ORDER.includes(key)) extras[key] = value;
  }
  return extras;
}

export function isGeneratedLegacyIndex(text: string): boolean {
  const lines = text.split("\n").map((l) => l.trim());
  if (lines[0] !== "# Anic Wiki Index") return false;
  return lines.every((line, idx) => {
    if (line === "") return true;
    if (idx === 0) return true;
    return /^- \[\[[^\]]+\]\].*$/.test(line);
  });
}
