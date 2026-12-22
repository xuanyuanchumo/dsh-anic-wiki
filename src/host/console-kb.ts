/**
 * 知识库只读用例：分页详情、页面详情、文档分页详情与学习上下文读取。
 * 职责：从 LexicalIndex/WikiStore 读取并投影为白名单 DTO；分页夹取；不暴露 sourcePath/sha256。
 * 边界：不访问宿主配置/网络；不触达 Vault 写入；错误统一抛 ConsoleError。
 * 质量属性：FR-29、FR-39、FR-40、SEC-03、REL-05、MNT-01。
 */
import type { AnicWikiConfig } from "../contracts/config";
import type { DocumentSourceType, LexicalIndex, StoredDocument } from "../contracts/ports";
import type {
  KnowledgeBaseDetailDto,
  KnowledgeBaseDocumentChunkDto,
  KnowledgeBaseDocumentDetailDto,
  KnowledgeBaseDocumentItemDto,
  KnowledgeBasePageDetailDto,
  KnowledgeBasePageItemDto,
  SlicePaginationDto,
} from "../shared/dto";
import { DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE, MAX_DOCUMENT_CHUNK_PAGE_SIZE } from "../shared/kb-study";
import {
  buildKnowledgeBaseSummaries,
  documentKnowledgeBaseId,
  normalizeKnowledgeBaseId,
  pageKnowledgeBaseId,
  type KnowledgeBaseDescriptor,
} from "../shared/knowledge-bases";
import { describeDocumentSource, normalizeDocumentSourceType } from "../shared/document-source";
import { ConsoleError } from "./console-error";
import {
  asPageType,
  clipBody,
  clipText,
  MAX_NAME_CHARS,
  MAX_SUMMARY_CHARS,
  MAX_TITLE_CHARS,
  PAGE_ID_RE,
  projectPageDetail,
} from "./console-page";
import type { WikiStoreLike } from "./status-types";

export const MAX_DETAIL_ITEMS = 50;
export const DEFAULT_DETAIL_ITEMS = 20;
const MAX_DOC_CHUNK_CHARS = 6000;
const DOC_ID_RE = /^[a-f0-9]{16}$/;

export interface ConsoleKbDeps {
  config: AnicWikiConfig;
  descriptors: () => readonly KnowledgeBaseDescriptor[];
  index: Pick<LexicalIndex, "listDocuments"> &
    Partial<Pick<LexicalIndex, "getDocument" | "listChunks" | "getChunk">>;
  wiki: WikiStoreLike;
  degraded: () => string[];
}

const MAX_FOCUS_CHUNK_ID = 999_999_999;

function asPositiveInt(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, asPositiveInt(value, fallback)));
}

/** 通用分页夹取：页码超界夹到末页（total=0 时固定第 1 页）。 */
export function paginateSlice<T>(
  all: readonly T[],
  limitRaw: unknown,
  pageRaw: unknown,
  defaults: { limit: number; maxLimit: number },
): { items: T[]; pagination: SlicePaginationDto } {
  const pageSize = clampInt(limitRaw, defaults.limit, 1, defaults.maxLimit);
  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(asPositiveInt(pageRaw, 1), totalPages);
  const start = (page - 1) * pageSize;
  return {
    items: all.slice(start, start + pageSize),
    pagination: {
      page,
      pageSize,
      total,
      totalPages,
      hasPrev: page > 1,
      hasNext: page < totalPages,
    },
  };
}

function resolveDescriptor(deps: ConsoleKbDeps, kbIdRaw: unknown): KnowledgeBaseDescriptor {
  let descriptors: readonly KnowledgeBaseDescriptor[] = [];
  try {
    descriptors = deps.descriptors();
  } catch {
    /* 回退未知知识库 */
  }
  const kbId = normalizeKnowledgeBaseId(kbIdRaw);
  const descriptor = kbId ? descriptors.find((kb) => kb.id === kbId) : undefined;
  if (!descriptor) throw new ConsoleError(400, "unknown_kb");
  return descriptor;
}

export async function getKnowledgeBaseDetail(
  deps: ConsoleKbDeps,
  kbIdRaw: unknown,
  limitRaw: number,
  pageRaw: number = 1,
  docPageRaw: number = 1,
): Promise<KnowledgeBaseDetailDto> {
  const descriptor = resolveDescriptor(deps, kbIdRaw);
  const [docList, pageList] = await Promise.all([
    deps.index.listDocuments().catch(() => []),
    deps.wiki.listPages().catch(() => [] as unknown[]),
  ]);
  const docsInKb = docList.filter((doc) => documentKnowledgeBaseId(doc) === descriptor.id);
  const pagesInKb = pageList
    .map((page) => page as Record<string, unknown>)
    .filter(
      (page) =>
        pageKnowledgeBaseId({
          type: typeof page.type === "string" ? page.type : "other",
          ...(typeof page.kbId === "string" ? { kbId: page.kbId } : {}),
        }) === descriptor.id,
    );
  const summaries = buildKnowledgeBaseSummaries(
    deps.descriptors(),
    { [descriptor.id]: docsInKb.length },
    { [descriptor.id]: pagesInKb.length },
  );
  const summary = summaries.find((item) => item.id === descriptor.id) ?? summaries[0];
  if (!summary) throw new ConsoleError(400, "unknown_kb");

  const pagesAll: KnowledgeBasePageItemDto[] = pagesInKb
    .map((page) => ({
      pageId: clipText(page.pageId, 200),
      title: clipText(page.title, MAX_TITLE_CHARS) || clipText(page.pageId, MAX_TITLE_CHARS),
      type: asPageType(page.type),
      summary: clipText(page.summary, MAX_SUMMARY_CHARS),
      updated: clipText(page.updated, 64),
      sources: Array.isArray(page.sources) ? Math.min(page.sources.length, 9999) : 0,
    }))
    .filter((page) => page.pageId !== "")
    .sort((a, b) =>
      a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.pageId.localeCompare(b.pageId),
    );
  const documentsAll: KnowledgeBaseDocumentItemDto[] = docsInKb
    .map((doc) => ({
      docId: clipText(doc.docId, 200),
      sourceName: clipText(doc.sourceName, MAX_NAME_CHARS) || "未命名文档",
      chunkCount: Math.max(0, Math.floor(doc.chunkCount)),
      importedAt: clipText(doc.importedAt, 64),
      sourceType: normalizeDocumentSourceType(doc.sourceType),
    }))
    .filter((doc) => doc.docId !== "")
    .sort((a, b) =>
      a.importedAt < b.importedAt
        ? 1
        : a.importedAt > b.importedAt
          ? -1
          : a.docId.localeCompare(b.docId),
    );

  const pageSlice = paginateSlice(pagesAll, limitRaw, pageRaw, {
    limit: DEFAULT_DETAIL_ITEMS,
    maxLimit: MAX_DETAIL_ITEMS,
  });
  const docSlice = paginateSlice(documentsAll, limitRaw, docPageRaw, {
    limit: DEFAULT_DETAIL_ITEMS,
    maxLimit: MAX_DETAIL_ITEMS,
  });
  const configuredDefault = normalizeKnowledgeBaseId(deps.config.knowledgeBases.defaultWrite);
  const scope = deps.config.knowledgeBases.recallScope ?? [];
  const recallScopeAll = scope.length === 0;
  return {
    kb: summary,
    isDefaultWrite: configuredDefault === descriptor.id,
    inRecallScope: recallScopeAll || scope.includes(descriptor.id),
    recallScopeAll,
    pages: pageSlice.items,
    documents: docSlice.items,
    truncated:
      pagesAll.length > pageSlice.pagination.pageSize ||
      documentsAll.length > docSlice.pagination.pageSize,
    pagination: { pages: pageSlice.pagination, documents: docSlice.pagination },
    degraded: Array.from(new Set(deps.degraded())),
  };
}

export async function getKnowledgeBasePageDetail(
  deps: ConsoleKbDeps,
  kbIdRaw: unknown,
  pageIdRaw: unknown,
): Promise<KnowledgeBasePageDetailDto> {
  const descriptor = resolveDescriptor(deps, kbIdRaw);
  const pageId = typeof pageIdRaw === "string" ? pageIdRaw.trim() : "";
  if (!PAGE_ID_RE.test(pageId)) throw new ConsoleError(400, "invalid_page_id");
  let raw: unknown;
  try {
    if (typeof deps.wiki.getPage === "function") {
      raw = await deps.wiki.getPage(pageId);
    } else {
      const list = await deps.wiki.listPages();
      raw = list.find(
        (item) =>
          item !== null &&
          typeof item === "object" &&
          (item as Record<string, unknown>).pageId === pageId,
      );
    }
  } catch {
    throw new ConsoleError(503, "unavailable");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConsoleError(404, "page_not_found");
  }
  const page = raw as Record<string, unknown>;
  const ownerKb = pageKnowledgeBaseId({
    type: typeof page.type === "string" ? page.type : "other",
    ...(typeof page.kbId === "string" ? { kbId: page.kbId } : {}),
  });
  if (ownerKb !== descriptor.id) throw new ConsoleError(404, "page_not_found");
  return projectPageDetail(page, descriptor.id, pageId, deps.degraded());
}

async function loadOwnedDocument(
  deps: ConsoleKbDeps,
  kbIdRaw: unknown,
  docIdRaw: unknown,
): Promise<{ descriptor: KnowledgeBaseDescriptor; doc: StoredDocument; docId: string }> {
  const descriptor = resolveDescriptor(deps, kbIdRaw);
  const docId = typeof docIdRaw === "string" ? docIdRaw.trim().toLowerCase() : "";
  if (!DOC_ID_RE.test(docId)) throw new ConsoleError(400, "invalid_doc_id");
  if (typeof deps.index.getDocument !== "function") {
    throw new ConsoleError(503, "unavailable");
  }
  let doc: StoredDocument | undefined;
  try {
    doc = await deps.index.getDocument(docId);
  } catch {
    throw new ConsoleError(503, "unavailable");
  }
  if (!doc || documentKnowledgeBaseId(doc) !== descriptor.id) {
    throw new ConsoleError(404, "document_not_found");
  }
  return { descriptor, doc, docId };
}

async function listDocumentChunks(
  deps: ConsoleKbDeps,
  docId: string,
): Promise<Array<{ chunkId: number; ordinal: number; headingPath: string; content: string }>> {
  if (typeof deps.index.listChunks !== "function") {
    throw new ConsoleError(503, "unavailable");
  }
  let chunks: Awaited<ReturnType<NonNullable<LexicalIndex["listChunks"]>>>;
  try {
    chunks = await deps.index.listChunks(docId);
  } catch {
    throw new ConsoleError(503, "unavailable");
  }
  return [...chunks]
    .sort((a, b) => a.ordinal - b.ordinal || a.chunkId - b.chunkId)
    .map((chunk) => ({
      chunkId: Math.max(0, Math.floor(chunk.chunkId)),
      ordinal: Math.max(0, Math.floor(chunk.ordinal)),
      headingPath: clipText(chunk.headingPath, 300),
      content: clipBody(chunk.content, MAX_DOC_CHUNK_CHARS).text,
    }));
}

export async function getKnowledgeBaseDocumentDetail(
  deps: ConsoleKbDeps,
  kbIdRaw: unknown,
  docIdRaw: unknown,
  pageRaw: number = 1,
  limitRaw: number = DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE,
  focusChunkIdRaw?: unknown,
): Promise<KnowledgeBaseDocumentDetailDto> {
  const { descriptor, doc, docId } = await loadOwnedDocument(deps, kbIdRaw, docIdRaw);
  const chunksAll = await listDocumentChunks(deps, docId);
  let resolvedPage = pageRaw;
  if (focusChunkIdRaw !== undefined) {
    if (
      typeof focusChunkIdRaw !== "number" ||
      !Number.isInteger(focusChunkIdRaw) ||
      focusChunkIdRaw < 0 ||
      focusChunkIdRaw > MAX_FOCUS_CHUNK_ID
    ) {
      throw new ConsoleError(400, "invalid_chunk_id");
    }
    const index = chunksAll.findIndex((chunk) => chunk.chunkId === focusChunkIdRaw);
    if (index < 0) throw new ConsoleError(404, "chunk_not_found");
    const pageSize = clampInt(
      limitRaw,
      DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE,
      1,
      MAX_DOCUMENT_CHUNK_PAGE_SIZE,
    );
    resolvedPage = Math.floor(index / pageSize) + 1;
  }
  const slice = paginateSlice(chunksAll, limitRaw, resolvedPage, {
    limit: DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE,
    maxLimit: MAX_DOCUMENT_CHUNK_PAGE_SIZE,
  });
  const totalChars = chunksAll.reduce((sum, chunk) => sum + Array.from(chunk.content).length, 0);
  const sourceType: DocumentSourceType = normalizeDocumentSourceType(doc.sourceType);
  const chunks: KnowledgeBaseDocumentChunkDto[] = slice.items;
  return {
    kbId: descriptor.id,
    docId,
    title:
      clipText(doc.sourceMeta?.pageTitle, MAX_TITLE_CHARS) ||
      clipText(doc.sourceName, MAX_NAME_CHARS) ||
      "未命名文档",
    sourceName: clipText(doc.sourceName, MAX_NAME_CHARS) || "未命名文档",
    sourceType,
    sourceLabel: describeDocumentSource(doc.sourceType, doc.sourceMeta),
    importedAt: clipText(doc.importedAt, 64),
    chunkCount: chunksAll.length,
    totalChars,
    chunks,
    pagination: slice.pagination,
    degraded: Array.from(new Set(deps.degraded())),
    ...(focusChunkIdRaw !== undefined ? { focusChunkId: focusChunkIdRaw as number } : {}),
  };
}

/** 学习辅助用：读取文档标题、拼接正文与分块列表（不带 sourcePath，不截断由上层控制）。 */
export async function loadKnowledgeBaseDocumentText(
  deps: ConsoleKbDeps,
  kbIdRaw: unknown,
  docIdRaw: unknown,
): Promise<{
  kbId: string;
  docId: string;
  title: string;
  text: string;
  sections: Array<{ chunkId: number; headingPath: string; content: string }>;
}> {
  const { descriptor, doc, docId } = await loadOwnedDocument(deps, kbIdRaw, docIdRaw);
  const chunks = await listDocumentChunks(deps, docId);
  const title =
    clipText(doc.sourceMeta?.pageTitle, MAX_TITLE_CHARS) ||
    clipText(doc.sourceName, MAX_NAME_CHARS) ||
    "未命名文档";
  const text = chunks
    .map((chunk) => `${chunk.headingPath ? `## ${chunk.headingPath}\n` : ""}${chunk.content}`)
    .join("\n\n");
  return {
    kbId: descriptor.id,
    docId,
    title,
    text,
    sections: chunks.map((chunk) => ({
      chunkId: chunk.chunkId,
      headingPath: chunk.headingPath,
      content: chunk.content,
    })),
  };
}
