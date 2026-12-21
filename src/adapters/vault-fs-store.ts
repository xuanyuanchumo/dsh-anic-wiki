/**
 * Vault 文件存储（Markdown + frontmatter，原子写 + 乐观锁 + 进程内串行）。
 * 职责：页面枚举/读取（兼容根目录与 chancelu 四层子目录）、提案提交、受管 index 区块重建。
 * 边界：只操作 vault 目录内 .md 与 index.md；不读写 .proposals；不改页面历史。
 * 失败模式：baseSha256 不匹配抛 AW_WRITE_CONFLICT；超限抛 AW_WRITE_TOO_LARGE；索引重建失败不回滚已落盘页面。
 * 质量属性：UP-06、UP-07、REL-03、REL-06、SEC-04。
 */
import path from "node:path";
import type {
  PagePatch,
  PageRecord,
  PageSourceRecord,
  ProposalRecord,
  WikiStore,
} from "../contracts/ports";
import { DomainError } from "../contracts/errors";
import { CHRONICLE_DIR, MAX_PAGE_BYTES } from "../contracts/constants";
import { parseFrontmatter } from "../core/frontmatter";
import { canonicalJson, sha256Hex } from "../core/hash";
import { sanitizeInlineText } from "../core/sanitize";
import {
  dailyFileStem,
  inferLegacyKnowledgeBaseId,
  normalizeKnowledgeBaseId,
  pageKnowledgeBaseId,
} from "../shared/knowledge-bases";
import { mergeApplicabilityFields } from "../shared/applicability";
import type { FileGuard } from "../stores/file-guard";
import {
  buildPageFromFiles,
  firstSummary,
  isGeneratedLegacyIndex,
  pageIdFromFile,
  pageIdFromFileName,
  pageToMarkdown,
  TYPE_DIRS,
  unknownFrontmatter,
} from "./vault-page-format";

export { buildPageFromFiles, pageToMarkdown };

const INDEX_START = "<!-- anic-wiki:index:start -->";
const INDEX_END = "<!-- anic-wiki:index:end -->";
/** chancelu 四层布局的日记目录为 chronicle/daily，旧布局为 chronicle/<date>.md。 */
const CHRONICLE_ROOT_DIR = path.posix.dirname(CHRONICLE_DIR);

export class VaultFsStore implements WikiStore {
  readonly kind = "fs" as const;
  private writeChain: Promise<void> = Promise.resolve();
  private readonly rawDir: string;

  constructor(
    readonly vaultDir: string,
    private readonly guard: FileGuard,
    options: { rawDir?: string } = {},
  ) {
    this.rawDir = options.rawDir ?? path.join(vaultDir, "raw");
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.writeChain.then(task, task);
    this.writeChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** 返回 pageId 可能所在的路径（按类型目录→其他类型目录→根目录），用于兼容上游四层布局。 */
  private pageFileCandidates(pageId: string, type?: PageRecord["type"]): string[] {
    const dailyStem = dailyFileStem(pageId);
    if (dailyStem !== undefined) {
      return [
        this.guard.resolvePagePath(path.join(this.vaultDir, CHRONICLE_DIR), dailyStem),
        this.guard.resolvePagePath(path.join(this.vaultDir, CHRONICLE_ROOT_DIR), dailyStem),
      ];
    }
    const dirs: string[] = [];
    const typed = type ? TYPE_DIRS[type] : undefined;
    if (typed) dirs.push(typed);
    for (const dir of Object.values(TYPE_DIRS)) {
      if (dir && !dirs.includes(dir)) dirs.push(dir);
    }
    const out = dirs.map((dir) =>
      this.guard.resolvePagePath(path.join(this.vaultDir, dir), pageId),
    );
    out.push(this.guard.resolvePagePath(this.vaultDir, pageId));
    return Array.from(new Set(out));
  }

  private async findExistingFile(
    pageId: string,
    type?: PageRecord["type"],
  ): Promise<{ file?: string; raw?: string }> {
    for (const file of this.pageFileCandidates(pageId, type)) {
      const raw = await this.guard.readTextIfExists(file, { maxBytes: MAX_PAGE_BYTES * 4 });
      if (raw !== undefined) return { file, raw };
    }
    return {};
  }

  private async pageFiles(): Promise<string[]> {
    const out: string[] = [];
    const dirs = Array.from(
      new Set([
        ...Object.values(TYPE_DIRS).filter((d): d is string => d !== undefined),
        CHRONICLE_DIR,
        CHRONICLE_ROOT_DIR,
      ]),
    );
    for (const dir of dirs) {
      const abs = path.join(this.vaultDir, dir);
      for (const name of await this.guard.listDir(abs)) {
        const lower = name.toLowerCase();
        if (!name.endsWith(".md") || name.startsWith(".") || lower === "index.md") continue;
        out.push(path.join(abs, name));
      }
    }
    for (const name of await this.guard.listDir(this.vaultDir)) {
      const lower = name.toLowerCase();
      if (!name.endsWith(".md") || name.startsWith(".")) continue;
      if (lower === "index.md" || lower === "schema.md") continue;
      out.push(path.join(this.vaultDir, name));
    }
    return Array.from(new Set(out));
  }

  /**
   * 枚举所有页面文件并保留原始 Markdown 与文件名推导 ID（不按 pageId 去重，供 lint 检测重复）。
   * 读取失败的文件静默跳过（与 listPages 降级一致）。
   */
  async listPageSources(): Promise<PageSourceRecord[]> {
    const out: PageSourceRecord[] = [];
    for (const file of await this.pageFiles()) {
      let raw: string | undefined;
      try {
        raw = await this.guard.readTextIfExists(file, { maxBytes: MAX_PAGE_BYTES * 4 });
      } catch {
        continue;
      }
      if (raw === undefined) continue;
      const data = parseFrontmatter(raw).data;
      const pageId = pageIdFromFile(file, data);
      if (pageId === "index") continue;
      const filePageId = pageIdFromFileName(file);
      out.push({ page: buildPageFromFiles(pageId, raw), raw, filePageId });
    }
    return out.sort((a, b) =>
      a.page.pageId < b.page.pageId
        ? -1
        : a.page.pageId > b.page.pageId
          ? 1
          : (a.filePageId ?? "").localeCompare(b.filePageId ?? ""),
    );
  }

  async listPages(): Promise<PageRecord[]> {
    const pages = new Map<string, PageRecord>();
    for (const record of await this.listPageSources()) {
      if (!pages.has(record.page.pageId)) pages.set(record.page.pageId, record.page);
    }
    return Array.from(pages.values()).sort((a, b) =>
      a.pageId < b.pageId ? -1 : a.pageId > b.pageId ? 1 : 0,
    );
  }

  async getPage(pageId: string): Promise<PageRecord | undefined> {
    let found: { file?: string; raw?: string };
    try {
      found = await this.findExistingFile(pageId);
    } catch {
      return undefined;
    }
    return found.raw === undefined ? undefined : buildPageFromFiles(pageId, found.raw);
  }

  async readIndex(): Promise<string | undefined> {
    return this.guard.readTextIfExists(path.join(this.vaultDir, "index.md"), {
      maxBytes: MAX_PAGE_BYTES * 4,
    });
  }

  private async writeIndexUnlocked(content: string): Promise<void> {
    await this.guard.atomicWrite(path.join(this.vaultDir, "index.md"), content, {
      maxBytes: MAX_PAGE_BYTES * 4,
    });
  }

  async writeIndex(content: string): Promise<void> {
    return this.enqueue(() => this.writeIndexUnlocked(content));
  }

  private renderIndexLines(pages: PageRecord[]): string[] {
    return pages.map((p) => {
      const title = sanitizeInlineText(p.title, 120) || p.pageId;
      return `- [[${p.pageId}]] ${title} (${p.type})`;
    });
  }

  private async rebuildIndexUnlocked(): Promise<void> {
    const pages = await this.listPages();
    const lines = this.renderIndexLines(pages);
    const managed = [INDEX_START, "## Anic Wiki Index", "", ...lines, "", INDEX_END].join("\n");
    const existing = await this.readIndex();
    if (existing === undefined || existing.trim() === "") {
      await this.writeIndexUnlocked(["# Anic Wiki Index", "", ...lines, ""].join("\n"));
      return;
    }
    const start = existing.indexOf(INDEX_START);
    const end = existing.indexOf(INDEX_END);
    if (start !== -1 && end > start) {
      const next = `${existing.slice(0, start)}${managed}${existing.slice(end + INDEX_END.length)}`;
      await this.writeIndexUnlocked(next);
      return;
    }
    if (isGeneratedLegacyIndex(existing)) {
      await this.writeIndexUnlocked(["# Anic Wiki Index", "", ...lines, ""].join("\n"));
      return;
    }
    const sep = existing.endsWith("\n") ? "\n" : "\n\n";
    await this.writeIndexUnlocked(`${existing}${sep}${managed}\n`);
  }

  /** 重建 index.md：已有上游手工内容保留，仅追加/替换受管标记区块；索引失败不回滚页面。 */
  async rebuildIndex(): Promise<void> {
    return this.enqueue(() => this.rebuildIndexUnlocked());
  }
  async commit(
    proposal: ProposalRecord,
    nowIso: string,
  ): Promise<{ pageId: string; sha256: string }> {
    return this.enqueue(() => this.commitUnlocked(proposal, nowIso));
  }
  private async commitUnlocked(
    proposal: ProposalRecord,
    nowIso: string,
  ): Promise<{ pageId: string; sha256: string }> {
    const target = proposal.targetPageId;
    const found = await this.findExistingFile(target);
    const current = found.raw === undefined ? undefined : buildPageFromFiles(target, found.raw);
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
    const patch: PagePatch = proposal.patch;
    const mergedSources = Array.from(new Set([...(current?.sources ?? []), ...patch.sources]));
    const body =
      patch.operation === "append" && current
        ? `${current.body.replace(/\n*$/, "")}\n\n${patch.body.trim()}\n`
        : `${patch.body.trim()}\n`;
    const kbId =
      normalizeKnowledgeBaseId(patch.kbId) ??
      (current ? pageKnowledgeBaseId(current) : inferLegacyKnowledgeBaseId(patch.type));
    const page: Omit<PageRecord, "sha256"> = {
      pageId: target,
      kbId,
      title: sanitizeInlineText(patch.title || current?.title || target, 160) || target,
      type: patch.type || current?.type || "other",
      aliases: patch.aliases.length ? patch.aliases : (current?.aliases ?? []),
      tags: patch.tags.length ? patch.tags : (current?.tags ?? []),
      summary: patch.summary || current?.summary || firstSummary(body),
      body,
      sources: mergedSources,
      updated: nowIso,
      contentHash: sha256Hex(body),
      ...mergeApplicabilityFields(patch, current),
    };
    const extras = found.raw === undefined ? {} : unknownFrontmatter(found.raw);
    const markdown = pageToMarkdown(page, body, extras);
    if (Buffer.byteLength(markdown, "utf8") > MAX_PAGE_BYTES) {
      throw new DomainError("AW_WRITE_TOO_LARGE", "页面超过 256 KiB 上限", "拆分页面或片段");
    }
    const file = found.file ?? this.targetFileForNew(target, page.type);
    await this.guard.atomicWrite(file, markdown, { maxBytes: MAX_PAGE_BYTES });
    try {
      await this.rebuildIndexUnlocked();
    } catch {
      /* 索引重建失败不回滚已提交页面；由 awiki_lint / awiki_reindex 修复 */
    }
    return { pageId: target, sha256: sha256Hex(markdown) };
  }
  private targetFileForNew(pageId: string, type: PageRecord["type"]): string {
    const dailyStem = dailyFileStem(pageId);
    if (dailyStem !== undefined) {
      return this.guard.resolvePagePath(path.join(this.vaultDir, CHRONICLE_DIR), dailyStem);
    }
    const dir = TYPE_DIRS[type];
    if (dir) return this.guard.resolvePagePath(path.join(this.vaultDir, dir), pageId);
    return this.guard.resolvePagePath(this.vaultDir, pageId);
  }

  /** 记录导入原文元数据指针（raw/<docId>.json），供可追溯重建与快照校验。 */
  async writeRawPointer(docId: string, meta: Record<string, unknown>): Promise<void> {
    if (!/^[a-f0-9]{16}$/.test(docId)) {
      throw new DomainError("AW_PATH_DENIED", "文档 ID 非法", "使用导入返回的 16 位十六进制 docId");
    }
    return this.enqueue(() =>
      this.guard.atomicWrite(path.join(this.rawDir, `${docId}.json`), `${canonicalJson(meta)}\n`),
    );
  }
}
