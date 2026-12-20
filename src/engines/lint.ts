/**
 * 确定性 Vault 校验器（5 类谓词 + stale 来源）。
 * 职责：枚举页面、校验章节/链接/引用/索引/内容哈希，写入 Error Book。
 * 边界：只读 Vault + 可选证据索引；不直接修复/不写页面。
 * 失败模式：无 Vault 页面返回空 issues；IO 错误向上抛出。
 * 质量属性：FR-15、UP-07、REL-04。
 */
import type { LexicalIndex, PageRecord, PageSourceRecord, WikiStore } from "../contracts/ports";
import { sha256Hex } from "../core/hash";
import { extractWikilinks } from "../core/graph";
import { parseFrontmatter } from "../core/frontmatter";
import type { ErrorBookStore } from "../stores/errorbook-store";
import { errorIdOf } from "../stores/errorbook-store";
import type { ValidationIssue } from "./compiler";
import { validatePageDraft } from "./compiler";
import { makeValidationIssue, validatePageFrontmatter } from "./compiler-validation";
import { buildHealthReport, type HealthReport, type WorkspaceBaselineProbe } from "./health";

const REF_RE = /^([a-f0-9]{16})#([0-9]+)(?:@([a-f0-9]{16}))?$/;
const DETERMINISTIC_ERROR_TYPES = new Set<string>([
  "incomplete_page",
  "dangling_link",
  "malformed_ref",
  "unseen_overwrite",
  "index_inconsistent",
  "stale_source",
]);

export interface LintResult {
  ok: boolean;
  pages: number;
  issues: ValidationIssue[];
  errorBookOpen: number;
  staleSourceCount: number;
  /** 只读健康巡检建议（冲突候选/标签缺失/过期候选），不参与 ok 判定、不自动修改。 */
  health: HealthReport;
}

export async function lintVault(input: {
  wiki: WikiStore;
  index?: LexicalIndex;
  errorBook?: ErrorBookStore;
  now: () => Date;
  /** 可选的工作区基线探测（由工具层计算，缺省时 health 不含 baselineDrift）。 */
  workspaceBaseline?: WorkspaceBaselineProbe;
}): Promise<LintResult> {
  const nowIso = input.now().toISOString();
  const records: PageSourceRecord[] = input.wiki.listPageSources
    ? await input.wiki.listPageSources()
    : (await input.wiki.listPages()).map((page) => ({ page }));
  const counts = new Map<string, number>();
  for (const rec of records) {
    counts.set(rec.page.pageId, (counts.get(rec.page.pageId) ?? 0) + 1);
  }
  const pages: PageRecord[] = [];
  const seenPageIds = new Set<string>();
  for (const rec of records) {
    if (seenPageIds.has(rec.page.pageId)) continue;
    seenPageIds.add(rec.page.pageId);
    pages.push(rec.page);
  }
  const pageIds = pages.map((p) => p.pageId);
  const indexContent = await input.wiki.readIndex();
  const issues: ValidationIssue[] = [];
  for (const [pageId, count] of counts) {
    if (count > 1) {
      issues.push(
        makeValidationIssue(
          "index_inconsistent",
          pageId,
          `检测到重复 pageId 页面文件（${count} 个）`,
        ),
      );
    }
  }
  for (const rec of records) {
    if (rec.raw === undefined) continue;
    const data = parseFrontmatter(rec.raw).data;
    issues.push(
      ...validatePageFrontmatter({
        data,
        pageId: rec.page.pageId,
        ...(rec.filePageId ? { filePageId: rec.filePageId } : {}),
        body: rec.page.body,
      }),
    );
  }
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
        errorId: errorIdOf("index_inconsistent", page.pageId, detail),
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
      errorId: errorIdOf("index_inconsistent", "index", detail),
    });
  } else if (indexContent !== undefined) {
    for (const pageId of pageIds) {
      if (!indexSet.has(pageId)) {
        const detail = `index.md 缺少页面 ${pageId}`;
        issues.push({
          errorType: "index_inconsistent",
          pageId: "index",
          detail,
          errorId: errorIdOf("index_inconsistent", "index", detail),
        });
      }
    }
  }
  if (input.errorBook) {
    const activeIds = new Set<string>();
    for (const iss of issues) {
      input.errorBook.add(iss.errorType, iss.pageId, iss.detail, nowIso);
      activeIds.add(errorIdOf(iss.errorType, iss.pageId, iss.detail));
    }
    // 复验关闭：确定性校验条目本轮不再出现即视为已修复，推进五阶段并 closed；LLM 建议项保持 open 供人工/后续裁决。
    for (const entry of input.errorBook.open()) {
      if (!DETERMINISTIC_ERROR_TYPES.has(entry.errorType)) continue;
      if (activeIds.has(entry.errorId)) continue;
      try {
        input.errorBook.resolve(entry.errorId, "复核通过：awiki_lint 不再报告该问题", nowIso);
      } catch {
        /* 历史异常阶段不阻断 lint 报告 */
      }
    }
  }
  const staleSourceCount = issues.filter((i) => i.errorType === "stale_source").length;
  const health = buildHealthReport(pages, nowIso, input.workspaceBaseline);
  return {
    ok: issues.length === 0,
    pages: pages.length,
    issues,
    errorBookOpen: input.errorBook ? input.errorBook.openCount() : 0,
    staleSourceCount,
    health,
  };
}

/** 读取页面 frontmatter 的 contentHash（供测试与修复使用）。 */
export function pageContentHash(markdown: string): string | undefined {
  const raw = parseFrontmatter(markdown).data.contentHash;
  return typeof raw === "string" ? raw : undefined;
}

export { REF_RE };
