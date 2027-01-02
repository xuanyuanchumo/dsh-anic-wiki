/**
 * awiki_read：读取证据原文窗口（docId）或 Wiki 页面正文与质量诊断（pageId）。
 * 职责：docId 模式按 chunkId/offset/length 读取证据；pageId 模式读取页面全文/窗口 + 四维质量诊断与修复建议。
 * 边界：只读；证据窗口上限 2400 字符，页面窗口上限 20000 字符（默认 8000）；docId/pageId 必须二选一。
 * 失败模式：非法参数 AW_BAD_REQUEST；文档/片段/页面/偏移不存在 AW_NOT_FOUND；诊断失败 fail-soft 省略 quality。
 * 质量属性：FR-10、FR-90、REL-05、SEC-06。
 */
import { READ_SCHEMA } from "../contracts/tools";
import { DEFAULT_READ_CHARS, MAX_READ_CHARS } from "../contracts/constants";
import { DomainError, okEnvelope } from "../contracts/errors";
import type { PageRecord } from "../contracts/ports";
import type { KnowledgeBasePageQualityDto } from "../shared/kb-dto";
import { pageKnowledgeBaseId } from "../shared/knowledge-bases";
import { buildPageQualityDiagnosis } from "../engines/quality-diagnosis";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optInt, optStr } from "./validate";

const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
const PAGE_READ_DEFAULT_CHARS = 8000;
const PAGE_READ_MAX_CHARS = 20_000;
const META_LIST_MAX = 50;

export function createReadTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_read",
    `读取证据片段或 Wiki 页面：传 docId（可配 chunkId/offset/length，默认 ${DEFAULT_READ_CHARS} 字符、上限 ${MAX_READ_CHARS}）读证据；传 pageId 读页面正文窗口（默认 ${PAGE_READ_DEFAULT_CHARS}、上限 ${PAGE_READ_MAX_CHARS} 字符）并附带四维质量诊断与修复建议（归档/被取代页缺省）。只读。`,
    READ_SCHEMA,
    (raw) =>
      guarded(async () => {
        const args = asObject(raw);
        const docId = optStr(args, "docId", 128);
        const pageIdRaw = optStr(args, "pageId", 64);
        if ((docId === undefined) === (pageIdRaw === undefined)) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            "docId 与 pageId 必须二选一",
            "读取证据片段传 docId；读取 Wiki 页面传 pageId",
          );
        }
        if (pageIdRaw !== undefined) return readPage(rt, args, pageIdRaw);
        return readChunk(rt, args, docId as string);
      }),
  );
}

async function readChunk(rt: ToolRuntime, args: Record<string, unknown>, docId: string) {
  const chunkId = optInt(args, "chunkId", 0, 1_000_000, undefined);
  const offset = optInt(args, "offset", 0, 10_000_000, 0) ?? 0;
  const length =
    optInt(args, "length", 1, MAX_READ_CHARS, DEFAULT_READ_CHARS) ?? DEFAULT_READ_CHARS;
  const doc = await rt.index.getDocument(docId);
  if (!doc)
    throw new DomainError(
      "AW_NOT_FOUND",
      `文档不存在：${docId}`,
      "先 awiki_search 或 awiki_status 确认 docId",
    );
  let base: number;
  let content: string;
  let headingPath: string;
  let totalLength: number;
  if (chunkId !== undefined) {
    const chunk = await rt.index.getChunk(docId, chunkId);
    if (!chunk)
      throw new DomainError(
        "AW_NOT_FOUND",
        `片段不存在：${docId}#${chunkId}`,
        "先 awiki_search 确认 chunkId",
      );
    if (offset >= chunk.content.length && offset > 0) {
      throw new DomainError(
        "AW_NOT_FOUND",
        `偏移超出块长度：${offset} >= ${chunk.content.length}`,
        "减小 offset 或读取下一块",
      );
    }
    base = chunk.start + offset;
    content = chunk.content.slice(offset, offset + length);
    headingPath = chunk.headingPath;
    totalLength = chunk.content.length;
  } else {
    const chunks = await rt.index.listChunks(docId);
    if (chunks.length === 0)
      throw new DomainError("AW_NOT_FOUND", `文档无片段：${docId}`, "重新导入该文档");
    const joined = chunks.map((c) => c.content).join("\n");
    if (offset >= joined.length && offset > 0) {
      throw new DomainError(
        "AW_NOT_FOUND",
        `偏移超出文档长度：${offset} >= ${joined.length}`,
        "减小 offset",
      );
    }
    base = (chunks[0]?.start ?? 0) + offset;
    content = joined.slice(offset, offset + length);
    headingPath = chunks[0]?.headingPath ?? "";
    totalLength = joined.length;
  }
  const end = base + content.length;
  const truncated = content.length === length && offset + length < totalLength;
  const data = {
    docId,
    chunkId: chunkId ?? 0,
    headingPath,
    content,
    offset: base,
    length: content.length,
    truncated,
    ...(truncated ? { nextOffset: offset + content.length } : {}),
    range: { start: base, end },
  };
  const text = `[kb:${docId}#${chunkId ?? 0}] ${headingPath || "正文"} (偏移 ${base}..${end}${truncated ? "，已截断" : ""})\n${content}`;
  return okEnvelope(text, data);
}

async function loadDiagnosis(
  rt: ToolRuntime,
  page: PageRecord | undefined,
): Promise<KnowledgeBasePageQualityDto | undefined> {
  if (!page || page.archived === true || page.supersededBy) return undefined;
  try {
    const all = await rt.wiki.listPages();
    const kbId = pageKnowledgeBaseId(page);
    const sameKb = all.filter(
      (p) => p !== null && typeof p === "object" && pageKnowledgeBaseId(p) === kbId,
    );
    if (!sameKb.some((p) => p.pageId === page.pageId)) sameKb.push(page);
    return buildPageQualityDiagnosis(page, sameKb, rt.now().toISOString()) ?? undefined;
  } catch {
    return undefined;
  }
}

async function readPage(rt: ToolRuntime, args: Record<string, unknown>, pageIdRaw: string) {
  const pageId = pageIdRaw.trim();
  if (!PAGE_ID_RE.test(pageId)) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      `pageId 非法：${pageIdRaw}`,
      "pageId 为 1–64 位小写字母/数字/连字符/下划线",
    );
  }
  const page = await rt.wiki.getPage(pageId);
  if (!page) {
    throw new DomainError(
      "AW_NOT_FOUND",
      `页面不存在：${pageId}`,
      "先 awiki_memory_search 或 awiki_search 确认 pageId",
    );
  }
  const offset = optInt(args, "offset", 0, 10_000_000, 0) ?? 0;
  const length =
    optInt(args, "length", 1, PAGE_READ_MAX_CHARS, PAGE_READ_DEFAULT_CHARS) ??
    PAGE_READ_DEFAULT_CHARS;
  const body = page.body ?? "";
  if (offset >= body.length && offset > 0) {
    throw new DomainError(
      "AW_NOT_FOUND",
      `偏移超出页面正文长度：${offset} >= ${body.length}`,
      "减小 offset",
    );
  }
  const content = body.slice(offset, offset + length);
  const truncated = content.length === length && offset + length < body.length;
  const quality = await loadDiagnosis(rt, page);
  const kbId = pageKnowledgeBaseId(page);
  const data = {
    pageId: page.pageId,
    kbId,
    title: page.title,
    type: page.type,
    summary: page.summary,
    tags: page.tags.slice(0, META_LIST_MAX),
    aliases: page.aliases.slice(0, META_LIST_MAX),
    sources: page.sources.slice(0, META_LIST_MAX),
    updated: page.updated,
    content,
    offset,
    length: content.length,
    truncated,
    ...(truncated ? { nextOffset: offset + content.length } : {}),
    ...(page.appliesTo ? { appliesTo: page.appliesTo } : {}),
    ...(page.validFrom ? { validFrom: page.validFrom } : {}),
    ...(page.validUntil ? { validUntil: page.validUntil } : {}),
    ...(page.supersededBy ? { supersededBy: page.supersededBy } : {}),
    ...(page.archived === true ? { archived: true } : {}),
    ...(quality ? { quality } : {}),
  };
  const lines = [
    `[page:${page.pageId}] ${page.title}（${page.type}${page.archived === true ? "，已归档" : ""}）`,
  ];
  if (page.summary) lines.push(`摘要：${page.summary}`);
  if (page.supersededBy) lines.push(`已由 [[${page.supersededBy}]] 取代`);
  if (page.archived === true) {
    lines.push(
      "本页已归档：不参与检索、召回与质量统计；可用 awiki_lifecycle(action=restore) 恢复。",
    );
  }
  if (quality) {
    const weak = quality.weak.length > 0 ? `薄弱维度：${quality.weak.join("、")}` : "四维均衡";
    const hints = quality.hints
      .slice(0, 3)
      .map((h) => h.text)
      .join("；");
    lines.push(
      `质量：${quality.grade} 级 ${quality.score}/100；${weak}${hints ? `；建议：${hints}` : ""}`,
    );
  }
  lines.push(
    `（正文偏移 ${offset}..${offset + content.length}${truncated ? "，已截断，可用 nextOffset 继续" : ""}）`,
  );
  lines.push(content);
  return okEnvelope(lines.join("\n"), data);
}
