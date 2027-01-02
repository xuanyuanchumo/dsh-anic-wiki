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
import { resolvePatchedSources } from "../shared/page-patch";
import type { FileGuard } from "../stores/file-guard";
import {
  buildPageFromFiles,
  firstSummary,
  isLocalizedPageFile,
  localizedPageStem,
  pageIdFromFile,
  pageIdFromFileName,
  pageToMarkdown,
  TYPE_DIRS,
  unknownFrontmatter,
} from "./vault-page-format";
import { mergeIndexMarkdown, renderIndexLines } from "./vault-index-format";
import { buildPageFileIndex, MAX_PAGE_FILE_READ_BYTES } from "./vault-file-index";

export { buildPageFromFiles, pageToMarkdown };

/** chancelu 四层布局的日记目录为 chronicle/daily，旧布局为 chronicle/<date>.md。 */
const CHRONICLE_ROOT_DIR = path.posix.dirname(CHRONICLE_DIR);

export class VaultFsStore implements WikiStore {
  readonly kind = "fs" as const;
  private writeChain: Promise<void> = Promise.resolve();
  private readonly rawDir: string;
  /** pageId → 实际页面文件路径索引（支持中文文件名懒扫描）；写入/枚举后增量维护。 */
  private fileIndex: Map<string, string> | null = null;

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
    // 中文文件名（title 派生）不在 pageId 候选路径内：懒建 pageId→文件索引并按需读取。
    let index = this.fileIndex;
    if (!index) {
      index = await this.buildFileIndex();
      this.fileIndex = index;
    }
    const mapped = index.get(pageId);
    if (!mapped) return {};
    const raw = await this.guard.readTextIfExists(mapped, { maxBytes: MAX_PAGE_BYTES * 4 });
    if (raw !== undefined) return { file: mapped, raw };
    // 索引指向的文件被外部同步/迁移删除时重建一次，避免读到陈旧映射。
    const rebuilt = await this.buildFileIndex();
    this.fileIndex = rebuilt;
    const remapped = rebuilt.get(pageId);
    if (!remapped) return {};
    const retryRaw = await this.guard.readTextIfExists(remapped, { maxBytes: MAX_PAGE_BYTES * 4 });
    return retryRaw === undefined ? {} : { file: remapped, raw: retryRaw };
  }

  /** 判断候选页面路径是否已存在（含超限/符号链接等不可读占用，保守视为已占用避免覆盖）。 */
  private async pagePathOccupied(file: string): Promise<boolean> {
    try {
      return (
        (await this.guard.readTextIfExists(file, { maxBytes: MAX_PAGE_BYTES * 4 })) !== undefined
      );
    } catch {
      return true;
    }
  }

  private async buildFileIndex(): Promise<Map<string, string>> {
    return buildPageFileIndex(await this.pageFiles(), (file) =>
      this.guard.readTextIfExists(file, { maxBytes: MAX_PAGE_FILE_READ_BYTES }),
    );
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
    const fileIndex = new Map<string, string>();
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
      if (!fileIndex.has(pageId)) fileIndex.set(pageId, file);
      // 中文文件名以 frontmatter pageId 为逻辑 ID，不参与 ASCII 文件名推导一致性比对。
      const filePageId = isLocalizedPageFile(file) ? undefined : pageIdFromFileName(file);
      out.push({
        page: buildPageFromFiles(pageId, raw),
        raw,
        ...(filePageId !== undefined ? { filePageId } : {}),
      });
    }
    this.fileIndex = fileIndex;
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

  private async rebuildIndexUnlocked(): Promise<void> {
    const pages = await this.listPages();
    const existing = await this.readIndex();
    await this.writeIndexUnlocked(mergeIndexMarkdown(existing, renderIndexLines(pages)));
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
    const mergedSources = resolvePatchedSources(patch, current);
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
    const file = found.file ?? (await this.chooseNewPageFile(target, page.type, page.title));
    await this.guard.atomicWrite(file, markdown, { maxBytes: MAX_PAGE_BYTES });
    if (this.fileIndex) this.fileIndex.set(target, file);
    try {
      await this.rebuildIndexUnlocked();
    } catch {
      /* 索引重建失败不回滚已提交页面；由 awiki_lint / awiki_reindex 修复 */
    }
    return { pageId: target, sha256: sha256Hex(markdown) };
  }
  private async chooseNewPageFile(
    pageId: string,
    type: PageRecord["type"],
    title: string,
  ): Promise<string> {
    const dailyStem = dailyFileStem(pageId);
    if (dailyStem !== undefined) {
      return this.guard.resolvePagePath(path.join(this.vaultDir, CHRONICLE_DIR), dailyStem);
    }
    const dir = TYPE_DIRS[type];
    const baseDir = dir ? path.join(this.vaultDir, dir) : this.vaultDir;
    const stem = localizedPageStem(title, pageId);
    if (stem === pageId) return this.guard.resolvePagePath(baseDir, pageId);
    const candidate = this.guard.resolveVaultNotePath(baseDir, stem);
    if (!(await this.pagePathOccupied(candidate))) return candidate;
    // 标题同名冲突：追加逻辑 pageId 前缀短码；仍冲突则递增序号，保证不覆盖其他页面。
    const suffixBase = `${Array.from(stem).slice(0, 48).join("").replace(/-+$/g, "")}-${pageId.slice(0, 16)}`;
    for (let n = 1; n <= 20; n += 1) {
      const suffix = n === 1 ? suffixBase : `${suffixBase}-${n}`;
      const next = this.guard.resolveVaultNotePath(baseDir, suffix);
      if (!(await this.pagePathOccupied(next))) return next;
    }
    const asciiFallback = this.guard.resolvePagePath(baseDir, pageId);
    if (!(await this.pagePathOccupied(asciiFallback))) return asciiFallback;
    throw new DomainError("AW_WRITE_CONFLICT", "页面文件名冲突过多", "清理或重命名冲突文件后重试");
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
