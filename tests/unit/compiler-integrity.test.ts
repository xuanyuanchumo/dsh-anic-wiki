/**
 * 编译与知识库完整性回归：unseen_overwrite、frontmatter 原始校验、显式关联/片段严格校验、
 * 导入冲突保护与 Error Book closed 重开。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { CompilerEngine } from "../../src/engines/compiler";
import { validatePageDraft, validatePageFrontmatter } from "../../src/engines/compiler-validation";
import { lintVault } from "../../src/engines/lint";
import { ImportService } from "../../src/engines/import-service";
import { MemoryWikiStore } from "../../src/adapters/memory-wiki-store";
import { VaultFsStore } from "../../src/adapters/vault-fs-store";
import { MemoryLexicalIndex } from "../../src/adapters/memory-lexical-index";
import { FileGuard } from "../../src/stores/file-guard";
import { ErrorBookStore } from "../../src/stores/errorbook-store";
import { normalizeConfig } from "../../src/config-normalize";
import { parseFrontmatter, serializeFrontmatter } from "../../src/core/frontmatter";
import { sha256Hex } from "../../src/core/hash";
import type { PageRecord, ProposalRecord } from "../../src/contracts/ports";
import type { ProposalStore } from "../../src/stores/proposal-store";

const NOW = new Date("2026-12-20T08:00:00.000Z");
const NOW_ISO = NOW.toISOString();
const SRC_A = "aaaaaaaaaaaaaaaa#0";
const SRC_B = "bbbbbbbbbbbbbbbb#1";
const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-integrity-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

const FULL_BODY = "## Key Facts\n\n- 事实\n\n## Related Pages\n\n## Related Sources\n";

function makePage(pageId: string, opts: Partial<PageRecord> = {}): PageRecord {
  const body = opts.body ?? FULL_BODY;
  return {
    pageId,
    kbId: opts.kbId ?? "general",
    title: opts.title ?? pageId,
    type: opts.type ?? "concept",
    aliases: opts.aliases ?? [],
    tags: opts.tags ?? [],
    summary: opts.summary ?? "摘要",
    body,
    sources: opts.sources ?? [SRC_A],
    updated: opts.updated ?? NOW_ISO,
    contentHash: opts.contentHash ?? sha256Hex(body),
    sha256: opts.sha256 ?? sha256Hex(pageId),
  };
}

function makeProposalStore(saved: ProposalRecord[]): ProposalStore {
  return {
    save: async (p: ProposalRecord) => {
      saved.push(p);
    },
  } as unknown as ProposalStore;
}

function validFrontmatter(pageId: string, body = FULL_BODY): string {
  return serializeFrontmatter(
    {
      pageId,
      kb: "general",
      type: "concept",
      title: pageId,
      aliases: [],
      tags: [],
      summary: "摘要",
      sources: [SRC_A],
      updated: NOW_ISO,
      contentHash: sha256Hex(body),
      schemaVersion: 1,
    },
    body,
  );
}

describe("compiler explicit input integrity", () => {
  it("rejects explicit relatedPageIds that are self, missing or cross-KB", async () => {
    const wiki = new MemoryWikiStore([
      makePage("existing-page"),
      makePage("foreign-page", { kbId: "experience" }),
    ]);
    const compiler = new CompilerEngine({
      wiki,
      proposals: makeProposalStore([]),
      now: () => NOW,
      idFactory: (p) => `${p}-1`,
    });
    const base = { summary: "主题", targetPageId: "new-page", kbId: "general" };
    await expect(compiler.compile({ ...base, relatedPageIds: ["new-page"] })).rejects.toThrow(
      /不能包含目标页面自身/,
    );
    await expect(compiler.compile({ ...base, relatedPageIds: ["ghost"] })).rejects.toThrow(
      /含不存在的页面：ghost/,
    );
    await expect(compiler.compile({ ...base, relatedPageIds: ["foreign-page"] })).rejects.toThrow(
      /含跨库页面：foreign-page/,
    );
    const ok = await compiler.compile({ ...base, relatedPageIds: ["existing-page"] });
    expect(ok.ok).toBe(true);
    expect(ok.relatedPageIds).toContain("existing-page");
  });

  it("rejects unseen_overwrite when update sources do not cover existing sources", async () => {
    const existing = makePage("existing-page", { sources: [SRC_A] });
    const wiki = new MemoryWikiStore([existing]);
    const compiler = new CompilerEngine({
      wiki,
      proposals: makeProposalStore([]),
      now: () => NOW,
      idFactory: (p) => `${p}-1`,
    });
    const res = await compiler.compile({
      summary: "更新摘要",
      targetPageId: "existing-page",
      evidence: [{ docId: "bbbbbbbbbbbbbbbb", chunkId: 1, content: "新事实" }],
    });
    expect(res.ok).toBe(false);
    expect(res.validation.errors.some((e) => e.errorType === "unseen_overwrite")).toBe(true);
    expect(
      res.validation.errors.some(
        (e) =>
          e.errorType === "unseen_overwrite" && e.detail.includes("sources 未覆盖目标已有来源"),
      ),
    ).toBe(true);

    const direct = await validatePageDraft(
      {
        pageId: "existing-page",
        title: "标题",
        type: "concept",
        aliases: [],
        tags: [],
        summary: "摘要",
        body: FULL_BODY,
        sources: [SRC_B],
      },
      { existingSources: [SRC_A, SRC_B] },
    );
    expect(
      direct.some((e) => e.detail.includes("sources 未覆盖目标已有来源 aaaaaaaaaaaaaaaa#0")),
    ).toBe(true);
    const covered = await validatePageDraft(
      {
        pageId: "existing-page",
        title: "标题",
        type: "concept",
        aliases: [],
        tags: [],
        summary: "摘要",
        body: FULL_BODY,
        sources: [SRC_A, SRC_B],
      },
      { existingSources: [SRC_A] },
    );
    expect(covered.some((e) => e.errorType === "unseen_overwrite")).toBe(false);
  });

  it("rejects missing chunkIds and more than 12 chunkIds in compileFromChunks", async () => {
    const compiler = new CompilerEngine({
      wiki: new MemoryWikiStore([]),
      proposals: makeProposalStore([]),
      now: () => NOW,
      idFactory: (p) => `${p}-1`,
    });
    const wikiIndex = {
      getChunk: async (_docId: string, chunkId: number) =>
        chunkId === 0 ? { content: "片段正文", contentHash: "h", headingPath: "H" } : undefined,
    };
    await expect(
      compiler.compileFromChunks({
        docId: "a".repeat(16),
        chunkIds: [0, 9],
        summary: "x",
        targetPageId: "p-missing",
        wikiIndex,
      }),
    ).rejects.toMatchObject({ code: "AW_NOT_FOUND" });
    await expect(
      compiler.compileFromChunks({
        docId: "a".repeat(16),
        chunkIds: Array.from({ length: 13 }, (_, i) => i),
        summary: "x",
        targetPageId: "p-too-many",
        wikiIndex,
      }),
    ).rejects.toMatchObject({ code: "AW_BAD_REQUEST" });
    const single = await compiler.compileFromChunks({
      docId: "a".repeat(16),
      chunkIds: [0, 0],
      summary: "x",
      targetPageId: "p-single",
      wikiIndex,
    });
    expect(single.ok).toBe(true);
    expect(single.proposal?.sources).toEqual([`${"a".repeat(16)}#0`]);
  });
});

describe("frontmatter validation and lint integration", () => {
  it("keeps serialized body newlines aligned with the contentHash baseline", () => {
    const body = "## Key Facts\n\n- fact\n";
    const md = serializeFrontmatter({ contentHash: sha256Hex(body) }, body);
    const parsed = parseFrontmatter(md);
    expect(parsed.body).toBe(body);
    expect(sha256Hex(parsed.body)).toBe(parsed.data.contentHash);
  });

  it("validates raw frontmatter required fields, types and file pageId consistency", () => {
    const data = {
      pageId: "good-page",
      kb: "general",
      type: "concept",
      title: "Good",
      aliases: ["a"],
      tags: ["t"],
      summary: "s",
      sources: [SRC_A],
      updated: NOW_ISO,
      contentHash: "a".repeat(64),
      schemaVersion: 1,
    };
    expect(
      validatePageFrontmatter({ data, pageId: "good-page", filePageId: "good-page", body: "" }),
    ).toEqual([]);
    const legacy = { ...data };
    delete (legacy as Record<string, unknown>).kb;
    delete (legacy as Record<string, unknown>).summary;
    delete (legacy as Record<string, unknown>).aliases;
    delete (legacy as Record<string, unknown>).tags;
    expect(
      validatePageFrontmatter({
        data: legacy,
        pageId: "good-page",
        filePageId: "good-page",
        body: "",
      }),
    ).toEqual([]);

    const broken = validatePageFrontmatter({
      data: {
        pageId: "other-id",
        kb: "Bad KB",
        type: "nonsense",
        title: "bad\ntitle",
        aliases: "x",
        tags: [1],
        summary: 2,
        sources: "x",
        updated: "",
        contentHash: "xyz",
        schemaVersion: 2,
      },
      pageId: "good-page",
      filePageId: "good-page",
      body: "",
    });
    expect(broken.some((e) => e.detail.includes("pageId 与文件名推导 ID 不一致"))).toBe(true);
    expect(broken.some((e) => e.detail.includes("frontmatter kb 非法"))).toBe(true);
    expect(broken.some((e) => e.detail.includes("frontmatter type 缺失或非法"))).toBe(true);
    expect(broken.some((e) => e.detail.includes("含控制字符"))).toBe(true);
    expect(broken.some((e) => e.detail.includes("aliases 非字符串数组"))).toBe(true);
    expect(broken.some((e) => e.detail.includes("tags 非字符串数组"))).toBe(true);
    expect(broken.some((e) => e.detail.includes("summary 非字符串"))).toBe(true);
    expect(broken.some((e) => e.detail.includes("sources 缺失或非字符串数组"))).toBe(true);
    expect(broken.some((e) => e.detail.includes("updated 缺失或非法"))).toBe(true);
    expect(broken.some((e) => e.detail.includes("contentHash 缺失或非法"))).toBe(true);
    expect(broken.some((e) => e.detail.includes("schemaVersion 缺失或非法"))).toBe(true);
  });

  it("detects missing frontmatter, pageId mismatch and duplicate page files through VaultFsStore", async () => {
    const vault = await tempDir();
    await fs.mkdir(path.join(vault, "concepts"), { recursive: true });
    await fs.mkdir(path.join(vault, "entities"), { recursive: true });
    await fs.writeFile(
      path.join(vault, "concepts", "broken.md"),
      "# 没有 frontmatter\n\n正文\n",
      "utf8",
    );
    await fs.writeFile(
      path.join(vault, "concepts", "wrongname.md"),
      validFrontmatter("actual-id"),
      "utf8",
    );
    await fs.writeFile(
      path.join(vault, "concepts", "dup-one.md"),
      validFrontmatter("duplicate"),
      "utf8",
    );
    await fs.writeFile(
      path.join(vault, "entities", "dup-two.md"),
      validFrontmatter("duplicate"),
      "utf8",
    );
    await fs.writeFile(
      path.join(vault, "index.md"),
      "# Index\n\n- [[broken]]\n- [[actual-id]]\n- [[duplicate]]\n",
      "utf8",
    );
    const guard = new FileGuard([vault]);
    const store = new VaultFsStore(vault, guard);
    const sources = await store.listPageSources();
    expect(sources).toHaveLength(4);
    expect(sources.map((s) => s.filePageId ?? "").sort((a, b) => a.localeCompare(b))).toEqual([
      "broken",
      "dup-one",
      "dup-two",
      "wrongname",
    ]);
    const res = await lintVault({ wiki: store, now: () => NOW });
    expect(res.pages).toBe(3);
    expect(
      res.issues.some((e) => e.pageId === "broken" && e.detail.includes("缺少或非法 pageId")),
    ).toBe(true);
    expect(
      res.issues.some(
        (e) =>
          e.pageId === "actual-id" &&
          e.detail.includes("frontmatter pageId 与文件名推导 ID 不一致（actual-id != wrongname）"),
      ),
    ).toBe(true);
    expect(
      res.issues.some(
        (e) => e.pageId === "duplicate" && e.detail.includes("检测到重复 pageId 页面文件（2 个）"),
      ),
    ).toBe(true);
  });

  it("keeps healthy MemoryWikiStore pages lint-clean with raw frontmatter validation enabled", async () => {
    const wiki = new MemoryWikiStore([makePage("healthy-page")]);
    await wiki.writeIndex("# Index\n\n- [[healthy-page]]\n");
    const res = await lintVault({ wiki, now: () => NOW });
    expect(res.ok).toBe(true);
    expect(res.issues).toEqual([]);
  });

  it("keeps VaultFsStore pages lint-clean after commit and index rebuild", async () => {
    const vault = await tempDir();
    const store = new VaultFsStore(vault, new FileGuard([vault]));
    const proposal: ProposalRecord = {
      proposalId: "prop-vault-1",
      kind: "page",
      targetPageId: "vault-page",
      baseSha256: null,
      patch: {
        operation: "create",
        title: "Vault Page",
        type: "concept",
        aliases: [],
        tags: [],
        summary: "摘要",
        body: FULL_BODY,
        sources: [SRC_A],
        kbId: "general",
      },
      sources: [SRC_A],
      summary: "摘要",
      origin: "compile",
      originRef: "test",
      status: "pending",
      createdAt: NOW_ISO,
      expiresAt: "2026-12-21T08:00:00.000Z",
      kbId: "general",
    };
    await store.commit(proposal, NOW_ISO);
    const res = await lintVault({ wiki: store, now: () => NOW });
    expect(res.issues).toEqual([]);
    expect(res.ok).toBe(true);
  });
});

describe("import protection and error book lifecycle", () => {
  it("rejects replace=false when content changed even if target KB changed", async () => {
    const dir = await tempDir();
    const guard = new FileGuard([dir]);
    const index = new MemoryLexicalIndex();
    await index.open();
    const svc = new ImportService({
      index,
      guard,
      config: normalizeConfig({}).cfg,
      now: () => NOW,
    });
    const md = path.join(dir, "doc.md");
    await fs.writeFile(md, "# A\n\n## B\n\n第一版内容。\n", "utf8");
    const first = await svc.importDocument({ path: md });
    expect(first.outcome).toBe("imported");
    expect(first.kbId).toBe("general");

    // 同 sha 仅迁移知识库：允许（不覆盖内容）
    const moved = await svc.importDocument({ path: md, kbId: "experience", replace: false });
    expect(moved.kbId).toBe("experience");
    expect((await index.getDocument(first.docId))?.kbId).toBe("experience");

    // 内容变化且 replace=false：即使指定不同知识库也必须拒绝
    await fs.writeFile(md, "# A\n\n## B\n\n第二版内容。\n", "utf8");
    await expect(svc.importDocument({ path: md, kbId: "general", replace: false })).rejects.toThrow(
      /replace=false/,
    );
    const stillOld = await index.getDocument(first.docId);
    expect(stillOld?.kbId).toBe("experience");
    expect(stillOld?.sha256).toBe(first.sha256);

    const replaced = await svc.importDocument({ path: md, kbId: "general", replace: true });
    expect(replaced.outcome).toBe("replaced");
    expect(replaced.kbId).toBe("general");
    index.close();
  });

  it("reopens a closed Error Book entry to discover on new evidence while keeping closed terminal", () => {
    const book = new ErrorBookStore();
    const a = book.add("incomplete_page", "p1", "缺少必需章节", NOW_ISO);
    book.resolve(a.errorId, "补齐章节", NOW_ISO);
    expect(book.openCount()).toBe(0);

    const closed = book.add("index_inconsistent", "p2", "index.md 缺失", NOW_ISO);
    book.resolve(closed.errorId, "已修复", NOW_ISO);
    expect(() => book.advance(closed.errorId, "attribute", undefined, NOW_ISO)).toThrow(/closed/);

    const nextIso = "2026-12-21T08:00:00.000Z";
    const reopened = book.add("incomplete_page", "p1", "缺少必需章节", nextIso);
    expect(reopened.stage).toBe("discover");
    expect(reopened.status).toBe("open");
    expect(reopened.constraint).toBe("");
    expect(reopened.closedAt).toBeNull();
    expect(reopened.updatedAt).toBe(nextIso);
    expect(book.openCount()).toBe(1);
    const again = book.add("incomplete_page", "p1", "缺少必需章节", "2026-12-22T08:00:00.000Z");
    expect(again.stage).toBe("discover");
    expect(again.updatedAt).toBe(nextIso);
  });
});
