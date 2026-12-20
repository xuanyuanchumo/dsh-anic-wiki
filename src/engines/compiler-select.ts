/**
 * 编译期选页（核心算法 §8.1 / §3.1，k≤5）。
 * 职责：合并调用方显式关联页与结构化关键词打分选出的同库相关页，确定性排序并限量。
 * 边界：纯函数；显式 ID 仅接受已存在页面，自动候选严格限制在目标知识库内并排除目标自身。
 * 失败模式：空页面/空查询返回显式去重结果，不抛错。
 * 质量属性：FR-15、FR-29、UP-04、REL-04。
 */
import type { PageRecord } from "../contracts/ports";
import { buildCorpusStats, keywordScore } from "../core/page-score";
import { normalizeQuery, queryTerms } from "../core/tokenize";
import { pageKnowledgeBaseId } from "../shared/knowledge-bases";

export const SELECT_PAGES_MAX = 5;

export interface SelectRelatedPagesInput {
  pages: readonly PageRecord[];
  kbId: string;
  excludePageId: string;
  query: string;
  explicitPageIds?: readonly string[];
  max?: number;
}

export function selectRelatedPages(input: SelectRelatedPagesInput): string[] {
  const max = Math.max(0, Math.min(SELECT_PAGES_MAX, Math.floor(input.max ?? SELECT_PAGES_MAX)));
  if (max === 0) return [];
  const byId = new Map(input.pages.map((page) => [page.pageId, page]));
  const chosen: string[] = [];
  const add = (pageId: string): void => {
    if (chosen.length >= max) return;
    if (pageId === input.excludePageId || chosen.includes(pageId)) return;
    if (!byId.has(pageId)) return;
    chosen.push(pageId);
  };
  for (const pageId of input.explicitPageIds ?? []) add(pageId);
  if (chosen.length >= max) return chosen;
  const terms = queryTerms(normalizeQuery(input.query).normalized);
  if (terms.length === 0) return chosen;
  const candidates = input.pages.filter(
    (page) =>
      page.pageId !== input.excludePageId &&
      !chosen.includes(page.pageId) &&
      pageKnowledgeBaseId(page) === input.kbId,
  );
  if (candidates.length === 0) return chosen;
  const fields = candidates.map((page) => ({
    pageId: page.pageId,
    title: page.title,
    aliases: page.aliases,
    tags: page.tags,
    summary: page.summary,
    body: page.body,
  }));
  const stats = buildCorpusStats(fields, terms);
  const ranked = fields
    .map((field) => ({ pageId: field.pageId, score: keywordScore(field, terms, stats) }))
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score || a.pageId.localeCompare(b.pageId));
  for (const item of ranked) add(item.pageId);
  return chosen;
}
