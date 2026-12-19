/**
 * Vault 文件存储（Markdown + frontmatter，原子写 + 乐观锁）。
 * 职责：页面枚举/读取、提案提交、index.md 重建。
 * 边界：只操作 vault 目录内 .md 与 index.md；不读写 .proposals；不改页面历史。
 * 失败模式：baseSha256 不匹配抛 AW_WRITE_CONFLICT；超限抛 AW_WRITE_TOO_LARGE。
 * 质量属性：UP-06、UP-07、REL-03、REL-06、SEC-04。
 */
import path from "node:path";
import type { PagePatch, PageRecord, ProposalRecord, WikiStore } from "../contracts/ports";
import { DomainError } from "../contracts/errors";
import { CHRONICLE_DIR, MAX_PAGE_BYTES } from "../contracts/constants";
import { parseFrontmatter, serializeFrontmatter } from "../core/frontmatter";
import { canonicalJson, sha256Hex } from "../core/hash";
import type { FileGuard } from "../stores/file-guard";

const PAGE_TYPES = [
  "entity",
  "concept",
  "comparison",
  "project",
  "query",
  "daily",
  "other",
] as const;
const FM_ORDER = [
  "pageId",
  "type",
  "title",
  "aliases",
  "tags",
  "summary",
  "sources",
  "updated",
  "contentHash",
  "schemaVersion",
];

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.map((x) => String(x));
  if (typeof v === "string" && v.trim() !== "") return [v];
  return [];
}

function asType(v: unknown): PageRecord["type"] {
  return (PAGE_TYPES as readonly string[]).includes(String(v))
    ? (v as PageRecord["type"])
    : "other";
}

function pageIdFromFile(file: string, data: Record<string, unknown>): string {
  if (typeof data.pageId === "string" && /^[a-z0-9][a-z0-9-_]{0,63}$/.test(data.pageId))
    return data.pageId;
  const base = path.basename(file, ".md");
  if (base === "index") return "index";
  if (/^\d{4}-\d{2}-\d{2}$/.test(base)) return `daily-${base}`;
  return (
    base
      .toLowerCase()
      .replace(/[^a-z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "page"
  );
}

function firstSummary(body: string): string {
  const text = body
    .replace(/^#+\s.*$/gm, "")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
  return text.slice(0, 180);
}

export function pageToMarkdown(page: Omit<PageRecord, "sha256">, body: string): string {
  const data: Record<string, unknown> = {
    pageId: page.pageId,
    type: page.type,
    title: page.title,
    aliases: page.aliases,
    tags: page.tags,
    summary: page.summary,
    sources: page.sources,
    updated: page.updated,
    contentHash: sha256Hex(body),
    schemaVersion: 1,
  };
  return serializeFrontmatter(data, body, FM_ORDER);
}

export function buildPageFromFiles(pageId: string, raw: string): PageRecord {
  const { data, body } = parseFrontmatter(raw);
  const title = typeof data.title === "string" && data.title.trim() !== "" ? data.title : pageId;
  return {
    pageId,
    title,
    type: asType(data.type),
    aliases: asStringArray(data.aliases),
    tags: asStringArray(data.tags),
    summary:
      typeof data.summary === "string" && data.summary !== "" ? data.summary : firstSummary(body),
    body,
    sources: asStringArray(data.sources),
    updated: typeof data.updated === "string" ? data.updated : new Date(0).toISOString(),
    contentHash: typeof data.contentHash === "string" ? data.contentHash : sha256Hex(body),
    sha256: sha256Hex(raw),
  };
}

export class VaultFsStore implements WikiStore {
  readonly kind = "fs" as const;

  constructor(
    readonly vaultDir: string,
    private readonly guard: FileGuard,
  ) {}

  private pageFile(pageId: string): string {
    if (pageId.startsWith("daily-") && /^daily-\d{4}-\d{2}-\d{2}$/.test(pageId)) {
      return path.join(this.vaultDir, CHRONICLE_DIR, `${pageId.slice(6)}.md`);
    }
    return this.guard.resolvePagePath(this.vaultDir, pageId);
  }

  private async pageFiles(): Promise<string[]> {
    const out: string[] = [];
    for (const name of await this.guard.listDir(this.vaultDir)) {
      if (name.endsWith(".md") && name !== "index.md" && !name.startsWith("."))
        out.push(path.join(this.vaultDir, name));
    }
    const dailyDir = path.join(this.vaultDir, CHRONICLE_DIR);
    for (const name of await this.guard.listDir(dailyDir)) {
      if (name.endsWith(".md") && !name.startsWith(".")) out.push(path.join(dailyDir, name));
    }
    return out.sort();
  }

  async listPages(): Promise<PageRecord[]> {
    const pages: PageRecord[] = [];
    for (const file of await this.pageFiles()) {
      const raw = await this.guard.readTextIfExists(file);
      if (raw === undefined) continue;
      const pageId = pageIdFromFile(file, parseFrontmatter(raw).data);
      if (pageId === "index") continue;
      pages.push(buildPageFromFiles(pageId, raw));
    }
    return pages.sort((a, b) => (a.pageId < b.pageId ? -1 : a.pageId > b.pageId ? 1 : 0));
  }

  async getPage(pageId: string): Promise<PageRecord | undefined> {
    let file: string;
    try {
      file = this.pageFile(pageId);
    } catch {
      return undefined;
    }
    const raw = await this.guard.readTextIfExists(file);
    return raw === undefined ? undefined : buildPageFromFiles(pageId, raw);
  }

  async readIndex(): Promise<string | undefined> {
    return this.guard.readTextIfExists(path.join(this.vaultDir, "index.md"));
  }

  async writeIndex(content: string): Promise<void> {
    await this.guard.atomicWrite(path.join(this.vaultDir, "index.md"), content, {
      maxBytes: MAX_PAGE_BYTES,
    });
  }

  async rebuildIndex(): Promise<void> {
    const pages = await this.listPages();
    const lines = [
      "# Anic Wiki Index",
      "",
      ...pages.map((p) => `- [[${p.pageId}]] ${p.title} (${p.type})`),
      "",
    ];
    await this.writeIndex(lines.join("\n"));
  }

  async commit(
    proposal: ProposalRecord,
    nowIso: string,
  ): Promise<{ pageId: string; sha256: string }> {
    const target = proposal.targetPageId;
    const file = this.pageFile(target);
    const current = await this.getPage(target);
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
    const page: Omit<PageRecord, "sha256"> = {
      pageId: target,
      title: patch.title || current?.title || target,
      type: patch.type || current?.type || "other",
      aliases: patch.aliases.length ? patch.aliases : (current?.aliases ?? []),
      tags: patch.tags.length ? patch.tags : (current?.tags ?? []),
      summary: patch.summary || current?.summary || firstSummary(body),
      body,
      sources: mergedSources,
      updated: nowIso,
      contentHash: sha256Hex(body),
    };
    const markdown = pageToMarkdown(page, body);
    if (Buffer.byteLength(markdown, "utf8") > MAX_PAGE_BYTES) {
      throw new DomainError("AW_WRITE_TOO_LARGE", "页面超过 256 KiB 上限", "拆分页面或片段");
    }
    await this.guard.atomicWrite(file, markdown, { maxBytes: MAX_PAGE_BYTES });
    await this.rebuildIndex();
    return { pageId: target, sha256: sha256Hex(markdown) };
  }

  /** 记录导入原文指针（raw/<docId>.json），供可追溯重建。 */
  async writeRawPointer(docId: string, meta: Record<string, unknown>): Promise<void> {
    await this.guard.atomicWrite(
      path.join(this.vaultDir, "raw", `${docId}.json`),
      `${canonicalJson(meta)}\n`,
    );
  }
}
