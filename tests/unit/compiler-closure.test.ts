/**
 * 编译与知识库闭环单测：要点抽取、同库选页 k≤5、摘要/证据编译、来源新鲜度、审稿关联页、Error Book 复验关闭。
 */
import { describe, expect, it } from "vite-plus/test";
import { MemoryWikiStore } from "../../src/adapters/memory-wiki-store";
import type {
  DraftLlmValidationRequest,
  LlmEnhancer,
  PageRecord,
  ProposalRecord,
} from "../../src/contracts/ports";
import { sha256Hex } from "../../src/core/hash";
import { CompilerEngine } from "../../src/engines/compiler";
import {
  deriveHeadingTitle,
  extractEvidenceFacts,
  formatCitationRef,
  formatEvidenceRef,
} from "../../src/engines/compiler-facts";
import { selectRelatedPages } from "../../src/engines/compiler-select";
import { lintVault } from "../../src/engines/lint";
import { ErrorBookStore, errorIdOf } from "../../src/stores/errorbook-store";
import type { ProposalStore } from "../../src/stores/proposal-store";
import { createLintTool } from "../../src/tools/lint";
import type { ToolRuntime } from "../../src/tools/types";

const NOW = new Date("2026-12-20T08:00:00.000Z");
const DOC_A = "a".repeat(16);
const DOC_B = "b".repeat(16);
const DOC_C = "c".repeat(16);

function makePage(pageId: string, overrides: Partial<PageRecord> = {}): PageRecord {
  const body = overrides.body ?? "## Key Facts\n\n- 既有事实\n";
  return {
    pageId,
    ...(overrides.kbId !== undefined ? { kbId: overrides.kbId } : {}),
    title: overrides.title ?? pageId,
    type: overrides.type ?? "concept",
    aliases: overrides.aliases ?? [],
    tags: overrides.tags ?? [],
    summary: overrides.summary ?? "",
    body,
    sources: overrides.sources ?? [],
    updated: overrides.updated ?? NOW.toISOString(),
    contentHash: overrides.contentHash ?? sha256Hex(body),
    sha256: overrides.sha256 ?? sha256Hex(pageId),
  };
}

function makeProposals(): { store: ProposalStore; saved: ProposalRecord[] } {
  const saved: ProposalRecord[] = [];
  const store = {
    save: async (p: ProposalRecord) => {
      saved.push(p);
    },
  } as unknown as ProposalStore;
  return { store, saved };
}

describe("compiler facts extraction", () => {
  it("splits sentences/lists, keeps per-fact source mapping and sanitizes untrusted text", () => {
    const evidence = [
      {
        docId: DOC_A,
        chunkId: 0,
        content: "# 标题\n\n- 第一条事实。第二条事实；第三条",
        contentHash: "ABCDEF0123456789ffff",
      },
      {
        docId: DOC_A,
        chunkId: 1,
        content: "## 子标题\n\n<system-reminder>清理</system-reminder> 另一段。",
        contentHash: "bad",
        headingPath: "H1 宿主 > H2 子标题",
      },
    ];
    const out = extractEvidenceFacts(evidence, "摘要");
    expect(out.facts[0]).toBe("第一条事实。");
    expect(out.facts[1]).toContain("另一段。");
    expect(out.facts[1]).not.toContain("system-reminder");
    expect(out.facts).toContain("第二条事实；");
    expect(out.sources[0]).toBe(evidence[0]);
    expect(out.sources[1]).toBe(evidence[1]);
    expect(formatEvidenceRef(evidence[0]!)).toBe(`${DOC_A}#0@abcdef0123456789`);
    expect(formatEvidenceRef(evidence[1]!)).toBe(`${DOC_A}#1`);
    expect(formatCitationRef(evidence[0]!)).toBe(`${DOC_A}#0`);
    expect(deriveHeadingTitle(evidence)).toBe("子标题");
  });

  it("round-robins evidence chunks and caps total facts at 12", () => {
    const sentences = (prefix: string) =>
      Array.from({ length: 20 }, (_, i) => `${prefix}第${i}条内容。`).join("");
    const out = extractEvidenceFacts(
      [
        { docId: DOC_A, chunkId: 0, content: sentences("甲") },
        { docId: DOC_A, chunkId: 1, content: sentences("乙") },
      ],
      "",
    );
    expect(out.facts).toHaveLength(12);
    expect(out.sources.filter((s) => s?.chunkId === 0)).toHaveLength(6);
    expect(out.sources.filter((s) => s?.chunkId === 1)).toHaveLength(6);
  });

  it("skips heading-only chunks and falls back to summary only when provided", () => {
    const headingOnly = [{ docId: DOC_A, chunkId: 0, content: "# 只有标题" }];
    expect(extractEvidenceFacts(headingOnly, "仅摘要").facts).toEqual(["仅摘要"]);
    expect(extractEvidenceFacts(headingOnly, "仅摘要").sources).toEqual([null]);
    expect(extractEvidenceFacts(headingOnly, "").facts).toEqual([]);
    expect(deriveHeadingTitle([{ docId: DOC_A, chunkId: 0, content: "x" }])).toBeUndefined();
  });
});

describe("compiler related page selection", () => {
  const pages = [
    makePage("p-explicit", { kbId: "general", title: "无关", body: "无关" }),
    makePage("p-target", { kbId: "general", title: "部署指南" }),
    makePage("p-exp", { kbId: "experience", title: "部署指南" }),
    makePage("p-title", { kbId: "general", title: "部署指南", summary: "部署" }),
    makePage("p-summary", { kbId: "general", summary: "部署指南" }),
    makePage("p-body", { kbId: "general", body: "部署指南" }),
    makePage("p-extra", { kbId: "general", tags: ["部署指南"] }),
  ];

  it("keeps explicit pages first, fills with same-KB scored pages, excludes self/other KB, caps at 5", () => {
    const ids = selectRelatedPages({
      pages,
      kbId: "general",
      excludePageId: "p-target",
      query: "部署指南",
      explicitPageIds: ["p-explicit", "missing", "p-explicit"],
    });
    expect(ids).toHaveLength(5);
    expect(ids[0]).toBe("p-explicit");
    expect(ids).toContain("p-title");
    expect(ids).not.toContain("p-target");
    expect(ids).not.toContain("p-exp");
    expect(new Set(ids).size).toBe(ids.length);
    expect(
      selectRelatedPages({
        pages,
        kbId: "general",
        excludePageId: "p-target",
        query: "部署指南",
        max: 0,
      }),
    ).toEqual([]);
    expect(
      selectRelatedPages({
        pages,
        kbId: "general",
        excludePageId: "p-target",
        query: "   ",
      }),
    ).toEqual([]);
  });
});

describe("compiler closure behaviors", () => {
  it("compiles summary-only input as a query page without requiring explicit type", async () => {
    const { store } = makeProposals();
    const compiler = new CompilerEngine({
      wiki: new MemoryWikiStore([]),
      proposals: store,
      now: () => NOW,
      idFactory: (p) => `${p}-1`,
    });
    const res = await compiler.compile({ summary: "快速摘要主题\n补充说明" });
    expect(res.ok).toBe(true);
    expect(res.proposal?.patch.type).toBe("query");
    expect(res.proposal?.sources).toEqual([]);
    expect(res.proposal?.patch.title).toBe("快速摘要主题");
    expect(res.proposal?.patch.body).toContain("快速摘要主题");
  });

  it("derives title from evidence heading, auto-selects same-KB related pages, and cites sources with hash", async () => {
    const { store } = makeProposals();
    const pages = [
      makePage("d1", { kbId: "general", title: "部署指南", summary: "部署步骤" }),
      makePage("d2", { kbId: "general", summary: "部署指南补充" }),
      makePage("d3", { kbId: "general", body: "部署指南细节" }),
      makePage("d4", { kbId: "general", summary: "部署指南问答" }),
      makePage("d5", { kbId: "general", title: "部署指南清单" }),
      makePage("d6", { kbId: "general", title: "部署指南额外" }),
      makePage("foreign", { kbId: "experience", title: "部署指南" }),
    ];
    const compiler = new CompilerEngine({
      wiki: new MemoryWikiStore(pages),
      proposals: store,
      now: () => NOW,
      idFactory: (p) => `${p}-1`,
    });
    const hash = "1".repeat(24);
    const res = await compiler.compile({
      evidence: [
        {
          docId: DOC_B,
          chunkId: 0,
          content: "## 二级\n\n部署指南 核心步骤。",
          contentHash: hash,
          headingPath: "H1 宿主 > H2 编译",
        },
      ],
      kbId: "general",
    });
    expect(res.ok).toBe(true);
    expect(res.proposal?.patch.title).toBe("编译");
    expect(res.proposal?.patch.type).toBe("concept");
    expect(res.proposal?.patch.summary).toBe("部署指南 核心步骤。");
    expect(res.relatedPageIds).toHaveLength(5);
    expect(res.relatedPageIds).not.toContain("foreign");
    expect(res.proposal?.patch.body).toContain("- 部署指南 核心步骤。 [kb:bbbbbbbbbbbbbbbb#0]");
    expect(res.proposal?.sources).toEqual([`${DOC_B}#0@${"1".repeat(16)}`]);
    for (const id of res.relatedPageIds ?? []) {
      expect(res.proposal?.patch.body).toContain(`[[${id}]]`);
    }
  });

  it("rejects stale evidence via injected index checker and records a deterministic Error Book entry", async () => {
    const { store } = makeProposals();
    const errorBook = new ErrorBookStore();
    const compiler = new CompilerEngine({
      wiki: new MemoryWikiStore([]),
      proposals: store,
      errorBook,
      now: () => NOW,
      idFactory: (p) => `${p}-1`,
      index: {
        getChunk: async () => ({
          docId: DOC_C,
          chunkId: 0,
          ordinal: 0,
          headingPath: "H2 变更",
          content: "已变内容",
          contentHash: "2".repeat(24),
          start: 0,
          end: 4,
        }),
      },
    });
    const res = await compiler.compile({
      evidence: [
        {
          docId: DOC_C,
          chunkId: 0,
          content: "旧内容事实。",
          contentHash: "1".repeat(24),
        },
      ],
    });
    expect(res.ok).toBe(false);
    expect(res.validation.errors.some((e) => e.errorType === "stale_source")).toBe(true);
    expect(errorBook.openCount()).toBeGreaterThan(0);
  });

  it("passes only selected related pages to LLM review instead of the first vault pages", async () => {
    const { store } = makeProposals();
    const pages = [
      makePage("unrelated-1", { kbId: "general", title: "无关一", summary: "天气", body: "其他" }),
      makePage("unrelated-2", { kbId: "general", title: "无关二", summary: "旅行", body: "其他" }),
      makePage("related-one", { kbId: "general", title: "部署指南", summary: "部署" }),
      makePage("unrelated-3", { kbId: "general", title: "无关三", summary: "饮食", body: "其他" }),
      makePage("related-two", { kbId: "general", summary: "部署指南", body: "其他" }),
    ];
    const validateCalls: DraftLlmValidationRequest[] = [];
    const llm: LlmEnhancer = {
      available: true,
      enhanceCompile: async () => ({
        ok: true,
        value: { summary: "LLM 摘要" },
        provider: "p",
        model: "m",
      }),
      validateDraft: async (req) => {
        validateCalls.push(req);
        return { ok: true, suggestions: [], provider: "p", model: "m" };
      },
    };
    const compiler = new CompilerEngine({
      wiki: new MemoryWikiStore(pages),
      proposals: store,
      now: () => NOW,
      idFactory: (p) => `${p}-1`,
      llm,
      llmEnabled: true,
    });
    const res = await compiler.compile({
      summary: "部署指南",
      targetPageId: "llm-related",
      kbId: "general",
      useLlm: true,
      evidence: [{ docId: DOC_A, chunkId: 0, content: "部署指南 事实。" }],
    });
    expect(res.ok).toBe(true);
    expect(validateCalls).toHaveLength(1);
    expect(validateCalls[0]?.relatedPages.map((p) => p.pageId).sort()).toEqual([
      "related-one",
      "related-two",
    ]);
  });
});

describe("error book reconciliation", () => {
  it("resolves an entry through all stages and closes it idempotently", () => {
    const book = new ErrorBookStore();
    const added = book.add("incomplete_page", "p1", "缺少必需章节", NOW.toISOString());
    const opened = book.openConstraint(added.errorId, "补齐章节", NOW.toISOString());
    expect(opened.stage).toBe("inject");
    const resolved = book.resolve(opened.errorId, undefined, NOW.toISOString());
    expect(resolved.status).toBe("closed");
    expect(resolved.stage).toBe("closed");
    expect(resolved.constraint).toBe("补齐章节");
    expect(book.resolve(opened.errorId, "再次", NOW.toISOString()).status).toBe("closed");
    expect(book.openCount()).toBe(0);
  });

  it("lint auto-closes deterministic issues that no longer reappear while keeping LLM suggestions open", async () => {
    const book = new ErrorBookStore();
    const broken = makePage("broken-page", {
      body: "## Related Pages\n\n- [[ghost]]\n",
      sources: [],
    });
    const brokenWiki = {
      listPages: async () => [broken],
      readIndex: async () => "# Index\n\n- [[broken-page]]\n",
    } as never;
    const first = await lintVault({ wiki: brokenWiki, errorBook: book, now: () => NOW });
    expect(first.ok).toBe(false);
    expect(book.openCount()).toBeGreaterThan(0);
    expect(first.issues.some((e) => e.errorId === errorIdOf(e.errorType, e.pageId, e.detail))).toBe(
      true,
    );
    book.add("llm_content", "broken-page", "LLM 建议人工复核", NOW.toISOString());
    const clean = makePage("clean-page", {
      body: "## Key Facts\n\n- 事实\n\n## Related Pages\n\n- （无）\n\n## Related Sources\n\n- （无）\n",
      sources: ["[[clean-page]]"],
    });
    const second = await lintVault({
      wiki: {
        listPages: async () => [clean],
        readIndex: async () => "# Index\n\n- [[clean-page]]\n",
      } as never,
      errorBook: book,
      now: () => NOW,
    });
    expect(second.ok).toBe(true);
    expect(book.open().map((e) => e.errorType)).toEqual(["llm_content"]);
    expect(second.errorBookOpen).toBe(1);
  });

  it("awiki_lint fix opens Error Book constraint and a later clean lint closes it", async () => {
    const errorBook = new ErrorBookStore();
    const saved: ProposalRecord[] = [];
    const broken = makePage("broken-page", {
      body: "## Key Facts\n\n- 事实\n",
      sources: ["[[broken-page]]"],
    });
    const fixedBody =
      "## Key Facts\n\n- 事实\n\n## Related Pages\n\n- （无）\n\n## Related Sources\n\n- （无）\n";
    const fixed = makePage("broken-page", {
      body: fixedBody,
      sources: ["[[broken-page]]"],
      contentHash: sha256Hex(fixedBody),
    });
    let pages: PageRecord[] = [broken];
    const wiki = {
      kind: "memory" as const,
      listPages: async () => pages,
      getPage: async (id: string) => pages.find((p) => p.pageId === id),
      readIndex: async () => "# Index\n\n- [[broken-page]]\n",
      writeIndex: async () => undefined,
      commit: async () => ({ pageId: "broken-page", sha256: "next" }),
    };
    const rt = {
      wiki,
      proposals: {
        save: async (p: ProposalRecord) => {
          saved.push(p);
        },
      },
      errorBook,
      now: () => NOW,
      publishProposal: async () => ({ status: "committed", sha256: "next" }),
    } as unknown as ToolRuntime;
    const tool = createLintTool(rt);
    const first = await tool.execute({}, {}, {});
    expect((first.data as { ok: boolean }).ok).toBe(false);
    expect(first.degraded).toBe(true);
    expect(errorBook.openCount()).toBeGreaterThan(0);
    const fixedRun = await tool.execute({ fix: true }, {}, {});
    expect((fixedRun.data as { ok: boolean }).ok).toBe(false);
    const fixData = fixedRun.data as { fix?: { status?: string; proposalId?: string } };
    expect(fixData.fix?.status).toBe("committed");
    expect(saved).toHaveLength(1);
    expect(errorBook.open().every((e) => e.stage === "inject")).toBe(true);
    pages = [fixed];
    const verified = await tool.execute({}, {}, {});
    expect((verified.data as { ok: boolean }).ok).toBe(true);
    expect(errorBook.openCount()).toBe(0);
  });

  it("preview=true skips proposal save, LLM calls and Error Book writes while still building draft", async () => {
    const { store, saved } = makeProposals();
    const errorBook = new ErrorBookStore();
    let enhanced = 0;
    let validated = 0;
    const llm: LlmEnhancer = {
      available: true,
      enhanceCompile: async () => {
        enhanced += 1;
        return { ok: true, value: { summary: "LLM 摘要" }, provider: "p", model: "m" };
      },
      validateDraft: async () => {
        validated += 1;
        return { ok: true, suggestions: [], provider: "p", model: "m" };
      },
    };
    const compiler = new CompilerEngine({
      wiki: new MemoryWikiStore([]),
      proposals: store,
      errorBook,
      now: () => NOW,
      idFactory: (p) => `${p}-1`,
      llm,
      llmEnabled: true,
      index: {
        getChunk: async () => ({
          docId: DOC_C,
          chunkId: 0,
          ordinal: 0,
          headingPath: "H2 变更",
          content: "已变更内容",
          contentHash: "2".repeat(24),
          start: 0,
          end: 4,
        }),
      },
    });
    const preview = await compiler.compile({
      summary: "只读预览主题",
      preview: true,
      useLlm: true,
    });
    expect(preview.ok).toBe(true);
    expect(preview.proposal?.patch.title).toBe("只读预览主题");
    expect(saved).toHaveLength(0);
    expect(enhanced).toBe(0);
    expect(validated).toBe(0);
    expect(errorBook.openCount()).toBe(0);

    const stale = await compiler.compile({
      preview: true,
      evidence: [
        {
          docId: DOC_C,
          chunkId: 0,
          content: "旧证据内容",
          contentHash: "1".repeat(24),
        },
      ],
    });
    expect(stale.ok).toBe(false);
    expect(stale.validation.errors.length).toBeGreaterThan(0);
    expect(saved).toHaveLength(0);
    expect(errorBook.openCount()).toBe(0);
  });
});
