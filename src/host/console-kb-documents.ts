/**
 * 知识库文档分页详情与学习上下文读取（v0.14.0 从 console-kb 拆分，FR-39/FR-40/FR-41）。
 * 职责：读取归属校验、片段排序投影、焦点片段定位与分页；不暴露 sourcePath/sha256。
 * 边界：只读 LexicalIndex；不写入/不调用模型；错误统一抛 ConsoleError。
 */
import type { DocumentSourceType, LexicalIndex, StoredDocument } from "../contracts/ports";
import type { KnowledgeBaseDocumentChunkDto, KnowledgeBaseDocumentDetailDto } from "../shared/dto";
import { DEFAULT_DOCUMENT_CHUNK_PAGE_SIZE, MAX_DOCUMENT_CHUNK_PAGE_SIZE } from "../shared/kb-study";
import { documentKnowledgeBaseId, type KnowledgeBaseDescriptor } from "../shared/knowledge-bases";
import { describeDocumentSource, normalizeDocumentSourceType } from "../shared/document-source";
import { ConsoleError } from "./console-error";
import { clampInt, paginateSlice } from "./console-kb-paging";
import { resolveDescriptor, type ConsoleKbDeps } from "./console-kb-context";
import { clipBody, clipText, MAX_NAME_CHARS, MAX_TITLE_CHARS } from "./console-page";
import { loadDocumentRelatedPages } from "./console-kb-links";

const MAX_DOC_CHUNK_CHARS = 6000;
const MAX_FOCUS_CHUNK_ID = 999_999_999;
const DOC_ID_RE = /^[a-f0-9]{16}$/;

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
  const relatedPages = await loadDocumentRelatedPages(
    deps,
    descriptor.id,
    docId,
    doc.sourcePath,
    doc.sourceName,
  );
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
    relatedPages,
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
