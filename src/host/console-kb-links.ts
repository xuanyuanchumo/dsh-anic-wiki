/**
 * 知识库页面↔文档双向引用投影（v0.15.0，FR-86）。
 * 职责：文档详情反查引用它的同库页面；页面详情反查 `[[pageId]]` 入链；仅输出 pageId/title/type 白名单。
 * 边界：只读 WikiStore.listPages；异常/畸形条目 fail-soft 返回空数组；不抛错、不阻断详情主流程、不泄漏路径/正文。
 * 失败模式：listPages 拒绝或页面缺字段时忽略该条目；上限 20 条避免大数据量拖慢单页详情。
 * 质量属性：FR-86、SEC-03、REL-05、MNT-01。
 */
import type { KnowledgeBaseRelatedPageDto } from "../shared/dto";
import { pageKnowledgeBaseId } from "../shared/knowledge-bases";
import { pageReferencesDocument, isValidWikiPageId } from "../shared/document-page-links";
import { extractWikiLinkPageIds } from "../shared/wiki-links";
import { asPageType, clipText, MAX_TITLE_CHARS } from "./console-page";
import type { ConsoleKbDeps } from "./console-kb-context";

const MAX_RELATED_PAGES = 20;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

async function listOwnedPages(
  deps: ConsoleKbDeps,
  kbId: string,
): Promise<Record<string, unknown>[]> {
  let raw: unknown[] = [];
  try {
    raw = await deps.wiki.listPages();
  } catch {
    return [];
  }
  const pages: Record<string, unknown>[] = [];
  for (const item of raw) {
    const page = asRecord(item);
    if (!page) continue;
    const owner = pageKnowledgeBaseId({
      type: typeof page.type === "string" ? page.type : "other",
      ...(typeof page.kbId === "string" ? { kbId: page.kbId } : {}),
    });
    if (owner === kbId) pages.push(page);
  }
  return pages;
}

function projectRelatedPage(page: Record<string, unknown>): KnowledgeBaseRelatedPageDto | null {
  const pageId = typeof page.pageId === "string" ? page.pageId.trim() : "";
  if (!isValidWikiPageId(pageId)) return null;
  const title =
    clipText(typeof page.title === "string" ? page.title : "", MAX_TITLE_CHARS) || pageId;
  return { pageId, title, type: asPageType(page.type) };
}

function sortAndLimit(pages: KnowledgeBaseRelatedPageDto[]): KnowledgeBaseRelatedPageDto[] {
  return pages.sort((a, b) => a.pageId.localeCompare(b.pageId)).slice(0, MAX_RELATED_PAGES);
}

/** 反查引用指定文档的同库页面（支持 docId#chunk 锚点与历史相对来源路径）。 */
export async function loadDocumentRelatedPages(
  deps: ConsoleKbDeps,
  kbId: string,
  docId: string,
  sourcePath?: string,
  sourceName?: string,
): Promise<KnowledgeBaseRelatedPageDto[]> {
  const pages = await listOwnedPages(deps, kbId);
  const related: KnowledgeBaseRelatedPageDto[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    if (!pageReferencesDocument(page.sources, docId, sourcePath, sourceName)) continue;
    const item = projectRelatedPage(page);
    if (!item || seen.has(item.pageId)) continue;
    seen.add(item.pageId);
    related.push(item);
  }
  return sortAndLimit(related);
}

/** 反查正文 `[[pageId]]` 指向当前页面的同库页面（排除自引用与代码片段）。 */
export async function loadPageBacklinks(
  deps: ConsoleKbDeps,
  kbId: string,
  targetPageId: string,
): Promise<KnowledgeBaseRelatedPageDto[]> {
  const pages = await listOwnedPages(deps, kbId);
  const related: KnowledgeBaseRelatedPageDto[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    const sourceId = typeof page.pageId === "string" ? page.pageId.trim() : "";
    if (!sourceId || sourceId === targetPageId) continue;
    const body = typeof page.body === "string" ? page.body : "";
    if (!extractWikiLinkPageIds(body).includes(targetPageId)) continue;
    const item = projectRelatedPage(page);
    if (!item || seen.has(item.pageId)) continue;
    seen.add(item.pageId);
    related.push(item);
  }
  return sortAndLimit(related);
}
