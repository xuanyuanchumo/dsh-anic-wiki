/**
 * 知识库只读用例：分页详情、页面详情、文档分页详情与学习上下文读取。
 * 职责：从 LexicalIndex/WikiStore 读取并投影为白名单 DTO；分页夹取；不暴露 sourcePath/sha256。
 * 边界：不访问宿主配置/网络；不触达 Vault 写入；错误统一抛 ConsoleError。
 * 质量属性：FR-29、FR-39、FR-40、SEC-03、REL-05、MNT-01。
 */
import type {
  KnowledgeBaseDetailDto,
  KnowledgeBaseDetailFilters,
  KnowledgeBaseDocumentItemDto,
  KnowledgeBasePageDetailDto,
  KnowledgeBasePageItemDto,
} from "../shared/dto";
import {
  buildKnowledgeBaseSummaries,
  documentKnowledgeBaseId,
  normalizeKnowledgeBaseId,
  pageKnowledgeBaseId,
} from "../shared/knowledge-bases";
import {
  DOCUMENT_SOURCE_TYPES,
  documentSourceTypeLabel,
  normalizeDocumentSourceType,
} from "../shared/document-source";
import { matchesKbListKeyword, normalizeKbListKeyword } from "../shared/kb-list-filter";
import { PAGE_TYPE_LABELS, PAGE_TYPES } from "../shared/page-types";
import { ConsoleError } from "./console-error";
import { DEFAULT_DETAIL_ITEMS, MAX_DETAIL_ITEMS, paginateSlice } from "./console-kb-paging";
import {
  asPageType,
  clipText,
  MAX_NAME_CHARS,
  MAX_SUMMARY_CHARS,
  MAX_TITLE_CHARS,
  PAGE_ID_RE,
  projectPageDetail,
} from "./console-page";
import { resolveDescriptor, type ConsoleKbDeps } from "./console-kb-context";
import { loadPageBacklinks } from "./console-kb-links";
import { loadPageQuality } from "./console-page-quality";

export { DEFAULT_DETAIL_ITEMS, MAX_DETAIL_ITEMS, paginateSlice } from "./console-kb-paging";
export type { ConsoleKbDeps } from "./console-kb-context";
export {
  getKnowledgeBaseDocumentDetail,
  loadKnowledgeBaseDocumentText,
} from "./console-kb-documents";

export async function getKnowledgeBaseDetail(
  deps: ConsoleKbDeps,
  kbIdRaw: unknown,
  limitRaw: number,
  pageRaw: number = 1,
  docPageRaw: number = 1,
  filters: KnowledgeBaseDetailFilters = {},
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
      ...(page.archived === true ? { archived: true } : {}),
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

  const filterPageType = filters.pageType?.trim() || undefined;
  const filterDocType = filters.documentSourceType?.trim() || undefined;
  const keyword = normalizeKbListKeyword(filters.keyword);
  const pagesByType: Record<string, number> = {};
  for (const t of PAGE_TYPES) pagesByType[t] = 0;
  for (const page of pagesAll) pagesByType[page.type] = (pagesByType[page.type] ?? 0) + 1;
  const documentsBySourceType: Record<string, number> = {};
  for (const t of DOCUMENT_SOURCE_TYPES) documentsBySourceType[t] = 0;
  for (const doc of documentsAll) {
    const key = doc.sourceType ?? "file";
    documentsBySourceType[key] = (documentsBySourceType[key] ?? 0) + 1;
  }
  const filteredPages = (
    filterPageType ? pagesAll.filter((page) => page.type === filterPageType) : pagesAll
  ).filter((page) =>
    matchesKbListKeyword(
      [page.pageId, page.title, page.summary, page.type, PAGE_TYPE_LABELS[page.type]],
      keyword,
    ),
  );
  const filteredDocs = (
    filterDocType
      ? documentsAll.filter((doc) => (doc.sourceType ?? "file") === filterDocType)
      : documentsAll
  ).filter((doc) =>
    matchesKbListKeyword(
      [doc.docId, doc.sourceName, doc.sourceType, documentSourceTypeLabel(doc.sourceType)],
      keyword,
    ),
  );

  const pageSlice = paginateSlice(filteredPages, limitRaw, pageRaw, {
    limit: DEFAULT_DETAIL_ITEMS,
    maxLimit: MAX_DETAIL_ITEMS,
  });
  const docSlice = paginateSlice(filteredDocs, limitRaw, docPageRaw, {
    limit: DEFAULT_DETAIL_ITEMS,
    maxLimit: MAX_DETAIL_ITEMS,
  });
  const configuredDefault = normalizeKnowledgeBaseId(deps.config.knowledgeBases.defaultWrite);
  const scope = deps.config.knowledgeBases.recallScope ?? [];
  const recallScopeAll = scope.length === 0;
  let proposalCounts = { pending: 0, total: 0 };
  if (deps.proposalStats) {
    try {
      const stats = await deps.proposalStats(descriptor.id);
      proposalCounts = {
        pending: Math.max(0, Math.floor(stats.pending)),
        total: Math.max(0, Math.floor(stats.total)),
      };
    } catch {
      /* 汇总降级：不影响知识库详情读取 */
    }
  }
  return {
    kb: summary,
    isDefaultWrite: configuredDefault === descriptor.id,
    inRecallScope: recallScopeAll || scope.includes(descriptor.id),
    recallScopeAll,
    pages: pageSlice.items,
    documents: docSlice.items,
    truncated:
      filteredPages.length > pageSlice.pagination.pageSize ||
      filteredDocs.length > docSlice.pagination.pageSize,
    pagination: { pages: pageSlice.pagination, documents: docSlice.pagination },
    classification: { pagesByType, documentsBySourceType },
    flow: {
      documents: docsInKb.length,
      chunks: docsInKb.reduce((sum, doc) => sum + Math.max(0, Math.floor(doc.chunkCount)), 0),
      pages: pagesInKb.length,
      pendingProposals: proposalCounts.pending,
      totalProposals: proposalCounts.total,
    },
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
  const detail = projectPageDetail(page, descriptor.id, pageId, deps.degraded());
  const backlinks = await loadPageBacklinks(deps, descriptor.id, pageId);
  const quality = await loadPageQuality(deps, descriptor.id, page);
  return { ...detail, backlinks, ...(quality ? { quality } : {}) };
}
