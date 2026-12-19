/**
 * 确定性 Vault 校验器（5 类谓词 + stale 来源）。
 * 职责：枚举页面、校验章节/链接/引用/索引/内容哈希，写入 Error Book。
 * 边界：只读 Vault + 可选证据索引；不直接修复/不写页面。
 * 失败模式：无 Vault 页面返回空 issues；IO 错误向上抛出。
 * 质量属性：FR-15、UP-07、REL-04。
 */
import type { LexicalIndex, WikiStore } from "../contracts/ports";
import { sha256Hex } from "../core/hash";
import { extractWikilinks } from "../core/graph";
import { parseFrontmatter } from "../core/frontmatter";
import type { ErrorBookStore } from "../stores/errorbook-store";
import type { ValidationIssue } from "./compiler";
import { validatePageDraft } from "./compiler";

const REF_RE = /^([a-f0-9]{16})#([0-9]+)(?:@([a-f0-9]{16}))?$/;

export interface LintResult {
  ok: boolean;
  pages: number;
  issues: ValidationIssue[];
  errorBookOpen: number;
  staleSourceCount: number;
}

export async function lintVault(input: {
  wiki: WikiStore;
  index?: LexicalIndex;
  errorBook?: ErrorBookStore;
  now: () => Date;
}): Promise<LintResult> {
  const pages = await input.wiki.listPages();
  const pageIds = pages.map((p) => p.pageId);
  const indexContent = await input.wiki.readIndex();
  const issues: ValidationIssue[] = [];
  const checkSource = async (
    docId: string,
    chunkId: number,
    expectedHash?: string,
  ): Promise<boolean> => {
    if (!input.index) return true;
    const chunk = await input.index.getChunk(docId, chunkId);
    if (!chunk) return false;
    if (expectedHash && chunk.contentHash.slice(0, 16) !== expectedHash) return false;
    return true;
  };
  for (const page of pages) {
    const pageIssues = await validatePageDraft(
      {
        pageId: page.pageId,
        title: page.title,
        type: page.type,
        aliases: page.aliases,
        tags: page.tags,
        summary: page.summary,
        body: page.body,
        sources: page.sources,
      },
      {
        allPageIds: pageIds,
        checkSource,
        ...(indexContent !== undefined ? { indexContent } : {}),
      },
    );
    for (const pi of pageIssues) issues.push(pi);
    if (page.contentHash !== sha256Hex(page.body)) {
      const detail = "contentHash 与正文不符";
      issues.push({
        errorType: "index_inconsistent",
        pageId: page.pageId,
        detail,
        errorId: sha256Hex(`${page.pageId}|${detail}`).slice(0, 12),
      });
    }
  }
  const indexSet = new Set(indexContent ? extractWikilinks(indexContent) : []);
  if (indexContent === undefined && pageIds.length > 0) {
    const detail = "index.md 缺失";
    issues.push({
      errorType: "index_inconsistent",
      pageId: "index",
      detail,
      errorId: sha256Hex(`index|${detail}`).slice(0, 12),
    });
  } else if (indexContent !== undefined) {
    for (const pageId of pageIds) {
      if (!indexSet.has(pageId)) {
        const detail = `index.md 缺少页面 ${pageId}`;
        issues.push({
          errorType: "index_inconsistent",
          pageId: "index",
          detail,
          errorId: sha256Hex(`index|${detail}`).slice(0, 12),
        });
      }
    }
  }
  const nowIso = input.now().toISOString();
  if (input.errorBook) {
    for (const iss of issues) input.errorBook.add(iss.errorType, iss.pageId, iss.detail, nowIso);
  }
  const staleSourceCount = issues.filter((i) => i.errorType === "stale_source").length;
  return {
    ok: issues.length === 0,
    pages: pages.length,
    issues,
    errorBookOpen: input.errorBook ? input.errorBook.openCount() : 0,
    staleSourceCount,
  };
}

/** 读取页面 frontmatter 的 contentHash（供测试与修复使用）。 */
export function pageContentHash(markdown: string): string | undefined {
  const raw = parseFrontmatter(markdown).data.contentHash;
  return typeof raw === "string" ? raw : undefined;
}

export { REF_RE };
