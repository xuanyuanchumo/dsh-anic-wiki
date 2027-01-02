/**
 * 内存 Wiki 存储（Vault 不可用/测试替身）。
 * 职责：与 VaultFsStore 同契约；内存 map 保存页面与索引。
 * 边界：不触碰磁盘；进程退出即丢失。
 * 失败模式：乐观锁冲突/超限与文件实现一致。
 * 质量属性：COMPAT-02、REL-05、UP-06。
 */
import type { PageRecord, PageSourceRecord, ProposalRecord, WikiStore } from "../contracts/ports";
import { DomainError } from "../contracts/errors";
import { MAX_PAGE_BYTES } from "../contracts/constants";
import { sha256Hex } from "../core/hash";
import { sanitizeInlineText } from "../core/sanitize";
import {
  inferLegacyKnowledgeBaseId,
  normalizeKnowledgeBaseId,
  pageKnowledgeBaseId,
} from "../shared/knowledge-bases";
import { mergeApplicabilityFields } from "../shared/applicability";
import { resolvePatchedSources } from "../shared/page-patch";
import { pageToMarkdown } from "./vault-fs-store";

export class MemoryWikiStore implements WikiStore {
  readonly kind = "memory" as const;
  private pages = new Map<string, PageRecord>();
  private index: string | undefined;

  constructor(initial: PageRecord[] = []) {
    for (const p of initial) this.pages.set(p.pageId, { ...p });
  }

  async listPages(): Promise<PageRecord[]> {
    return Array.from(this.pages.values())
      .map((p) => ({ ...p }))
      .sort((a, b) => (a.pageId < b.pageId ? -1 : a.pageId > b.pageId ? 1 : 0));
  }

  async listPageSources(): Promise<PageSourceRecord[]> {
    return (await this.listPages()).map((page) => ({
      page,
      raw: pageToMarkdown(page, page.body),
      filePageId: page.pageId,
    }));
  }

  async getPage(pageId: string): Promise<PageRecord | undefined> {
    const page = this.pages.get(pageId);
    return page ? { ...page } : undefined;
  }

  async readIndex(): Promise<string | undefined> {
    return this.index;
  }

  async writeIndex(content: string): Promise<void> {
    this.index = content;
  }

  async commit(
    proposal: ProposalRecord,
    nowIso: string,
  ): Promise<{ pageId: string; sha256: string }> {
    const current = this.pages.get(proposal.targetPageId);
    if (proposal.baseSha256 === null) {
      if (current)
        throw new DomainError(
          "AW_WRITE_CONFLICT",
          "目标页面已存在，与新建提案冲突",
          "重新读取页面后提交新提案",
        );
    } else if (!current || current.sha256 !== proposal.baseSha256) {
      throw new DomainError(
        "AW_WRITE_CONFLICT",
        "页面版本已变化，baseSha256 不匹配",
        "重新读取页面后提交新提案",
      );
    }
    const patch = proposal.patch;
    const body =
      patch.operation === "append" && current
        ? `${current.body.replace(/\n*$/, "")}\n\n${patch.body.trim()}\n`
        : `${patch.body.trim()}\n`;
    const kbId =
      normalizeKnowledgeBaseId(patch.kbId) ??
      (current ? pageKnowledgeBaseId(current) : inferLegacyKnowledgeBaseId(patch.type));
    const page: Omit<PageRecord, "sha256"> = {
      pageId: proposal.targetPageId,
      kbId,
      title:
        sanitizeInlineText(patch.title || current?.title || proposal.targetPageId, 160) ||
        proposal.targetPageId,
      type: patch.type || current?.type || "other",
      aliases: patch.aliases.length ? patch.aliases : (current?.aliases ?? []),
      tags: patch.tags.length ? patch.tags : (current?.tags ?? []),
      summary: patch.summary || current?.summary || "",
      body,
      sources: resolvePatchedSources(patch, current),
      updated: nowIso,
      contentHash: sha256Hex(body),
      ...mergeApplicabilityFields(patch, current),
    };
    const markdown = pageToMarkdown(page, body);
    if (Buffer.byteLength(markdown, "utf8") > MAX_PAGE_BYTES) {
      throw new DomainError("AW_WRITE_TOO_LARGE", "页面超过 256 KiB 上限", "拆分页面或片段");
    }
    const sha256 = sha256Hex(markdown);
    this.pages.set(page.pageId, { ...page, sha256 });
    const pages = await this.listPages();
    this.index = [
      "# Anic Wiki Index",
      "",
      ...pages.map((p) => {
        const title = sanitizeInlineText(p.title, 120) || p.pageId;
        return `- [[${p.pageId}]] ${title} (${p.type})`;
      }),
      "",
    ].join("\n");
    return { pageId: page.pageId, sha256 };
  }
}
