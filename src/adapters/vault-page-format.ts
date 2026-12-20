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

const PAGE_TYPES = [
  "entity",
  "concept",
  "comparison",
  "project",
  "query",
  "daily",
  "other",
] as const;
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
  "sources",
  "updated",
  "contentHash",
  "schemaVersion",
];
export const TYPE_DIRS: Partial<Record<PageRecord["type"], string>> = {
  entity: "entities",
  concept: "concepts",
  comparison: "comparisons",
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

/** 仅由文件名推导的页面 ID（不读取 frontmatter，用于检测 pageId 与文件名不一致）。 */
export function pageIdFromFileName(file: string): string {
  const base = path.basename(file, ".md");
  if (base === "index") return "index";
  if (isDailyFileStem(base)) return `daily-${base}`;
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
