/**
 * 引擎层单测（二）：意图路由、召回多路融合与解释、确定性编译/校验/错误簿、Vault Lint、治理反馈。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import { normalizeConfig } from "../../src/config";
import { MAX_PAGE_BYTES, RRF_WEIGHTS } from "../../src/contracts/constants";
import type { PageRecord, ProposalRecord, WikiStore } from "../../src/contracts/ports";
import { sha256Hex } from "../../src/core/hash";
import { parseFrontmatter, serializeFrontmatter } from "../../src/core/frontmatter";
import { sanitizeUntrusted, truncateHeadTail, truncateSafe } from "../../src/core/sanitize";
import { MemoryLexicalIndex } from "../../src/adapters/memory-lexical-index";
import { MemoryWikiStore } from "../../src/adapters/memory-wiki-store";
import { ErrorBookStore } from "../../src/stores/errorbook-store";
import { HeuristicRouter } from "../../src/engines/intent-router";
import { RecallEngine, escapeForFts, renderRecallMessage } from "../../src/engines/recall";
import { explainRecall, lastRecallView } from "../../src/engines/explain";
import { CompilerEngine, validatePageDraft, renderPageMarkdown } from "../../src/engines/compiler";
import { resolveAutoCompilePageId } from "../../src/engines/compiler-llm";
import { REF_RE, lintVault, pageContentHash } from "../../src/engines/lint";
import { GovernanceEngine } from "../../src/engines/governance";
import type { ProposalStore } from "../../src/stores/proposal-store";
const NOW = new Date("2026-12-17T08:00:00.000Z");
const now = () => NOW;
const tmpDirs: string[] = [];

afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

function makePage(pageId: string, overrides: Partial<PageRecord> = {}): PageRecord {
  const body = overrides.body ?? "## Key Facts\n\n- 事实\n";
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

describe("intent router & recall engine", () => {
  it("routes with override and rolling outcome window", () => {
    const auto = new HeuristicRouter("auto");
    expect(auto.route("原文出处在哪里？").route).toBe("evidence");
    expect(auto.route("").route).toBe("none");
    for (let i = 0; i < 7; i += 1)
      auto.recordOutcome({ evidenceHit: i % 2 === 0, wikiHit: i % 3 === 0 });
    expect(auto.route("知识库怎么工作").route).toBe("both");

    const forced = new HeuristicRouter("wiki");
    expect(forced.route("原文出处在哪里？").route).toBe("wiki");
    expect(forced.route("跳过检索").route).toBe("none");
    const forcedBoth = new HeuristicRouter("both");
    expect(forcedBoth.route("任意问题").route).toBe("both");
    const forcedEv = new HeuristicRouter("evidence");
    expect(forcedEv.route("知识库怎么工作").route).toBe("evidence");
  });

  it("fuses evidence, wiki graph, temporal and evidence-link lanes", async () => {
    const docText =
      "# 知识图谱\n\n## 预算\n\n知识库使用证据检索，最近更新了预算上限 1200 token。\n";
    const docId = "d".repeat(16);
    const doc = {
      docId,
      sourcePath: "/tmp/doc.md",
      sourceName: "doc.md",
      sha256: sha256Hex(docText),
      byteSize: Buffer.byteLength(docText),
      chunks: [
        {
          ordinal: 0,
          headingPath: "知识图谱/预算",
          content: docText,
          contentHash: sha256Hex(docText),
          start: 0,
          end: docText.length,
        },
      ],
    };
    const index = new MemoryLexicalIndex();
    await index.open();
    await index.replaceDocument(doc, NOW.toISOString());
    const pages = [
      makePage("kb-budget", {
        title: "知识库预算",
        summary: "知识库预算与证据检索",
        sources: [`${docId}#0`],
        body: "## Key Facts\n\n- 知识库预算见 [[kb-other]]\n",
        updated: NOW.toISOString(),
      }),
      makePage("kb-other", {
        title: "其他页面",
        summary: "关联页面",
        body: "## Key Facts\n\n- 链接回 [[kb-budget]]\n",
      }),
    ];
    const wiki = new MemoryWikiStore(pages);
    const cfg = normalizeConfig({ recall: { route: "both", wikiTopK: 3, topK: 5 } }).cfg;
    let n = 0;
    const recall = new RecallEngine({
      index,
      wiki,
      config: cfg,
      now,
      idFactory: (p) => `${p}-fixed-${++n}`,
    });
    const res = await recall.recall({ query: "知识库 最近 预算", sessionHash: "s", turn: 1 });
    expect(res.trace.route).toBe("both");
    expect(res.trace.traceId).toBe("tr-fixed-1");
    expect(res.evidenceItems.length).toBeGreaterThan(0);
    expect(res.wikiItems.length).toBeGreaterThan(0);
    const allEvidence = await recall.searchEvidence("知识库 预算", { mode: "lexical", topK: 5 });
    const emptyScope = await recall.searchEvidence("知识库 预算", {
      mode: "lexical",
      topK: 5,
      kbIds: [],
    });
    expect(allEvidence.dto.items.length).toBeGreaterThan(0);
    expect(emptyScope.dto.items.length).toBe(allEvidence.dto.items.length);
    expect(res.messageText).toContain("<anic-wiki-recall");
    expect(res.messageText).toContain("[证据]");
    expect(res.messageText).toContain("[Wiki]");
    expect(RRF_WEIGHTS.graph).toBe(0.8);
    expect(recall.getTrace("tr-fixed-1")?.route).toBe("both");
    expect(recall.getTrace("missing")).toBeNull();
    expect(recall.getLastTrace()?.traceId).toBe("tr-fixed-1");
    expect(recall.listTraces(1)[0]?.traceId).toBe("tr-fixed-1");
    expect(explainRecall(recall)?.traceId).toBe("tr-fixed-1");
    expect(explainRecall(recall, "tr-fixed-1")?.candidates.length).toBeGreaterThan(0);
    expect(lastRecallView(recall)?.traceId).toBe("tr-fixed-1");

    const wikiOnlyCfg = normalizeConfig({ recall: { route: "wiki" } }).cfg;
    const wikiOnly = new RecallEngine({ index, wiki, config: wikiOnlyCfg, now });
    const wres = await wikiOnly.recall({ query: "知识库", turn: 2 });
    expect(wres.trace.route).toBe("wiki");
    expect(wres.evidenceItems).toHaveLength(0);
    expect(wres.wikiItems.length).toBeGreaterThan(0);

    const noneCfg = normalizeConfig({ recall: { route: "auto" } }).cfg;
    const noneEngine = new RecallEngine({ index, wiki, config: noneCfg, now });
    const nres = await noneEngine.recall({ query: "跳过检索" });
    expect(nres.trace.route).toBe("none");
    expect(nres.plan.inject).toBe(false);
    expect(explainRecall(noneEngine, "nope")).toBeNull();
    expect(lastRecallView(new RecallEngine({ index, wiki, config: noneCfg, now }))).toBeNull();
    expect(explainRecall(new RecallEngine({ index, wiki, config: noneCfg, now }))).toBeNull();
    noneEngine.getRouter().recordOutcome({ evidenceHit: true, wikiHit: false });
    expect(noneEngine.getRouter().route("知识库怎么工作").route).toBe("both");

    // 自定义 router 可控制 route 与记录 outcome（覆盖 trace 轮转）
    const router = new HeuristicRouter("auto");
    const custom = new RecallEngine({ index, wiki, config: noneCfg, router, now });
    for (let i = 0; i < 23; i += 1) await custom.recall({ query: `知识库 ${i}` });
    expect(custom.listTraces(50).length).toBeLessThanOrEqual(20);
    expect(custom.getLastTrace()).not.toBeNull();

    const hybrid = await recall.searchEvidence("知识库", { mode: "hybrid", topK: 99 });
    expect(hybrid.degraded).toBe(true);
    expect(hybrid.dto.degradedReasons).toContain("vector");
    expect(hybrid.dto.items.length).toBeGreaterThan(0);
    const lex = await recall.searchEvidence("知识库", { mode: "lexical", topK: 1, docId });
    expect(lex.degraded).toBe(false);
    expect(lex.dto.items.length).toBe(1);
    expect(escapeForFts('a "b" 知识库')).toContain('"');
    const rendered = renderRecallMessage(
      {
        ...nres.plan,
        items: [{ id: "ghost", plane: "evidence", tokens: 1, score: 1, rank: 1, lane: "lexical" }],
      },
      new Map(),
      "tr-x",
    );
    expect(rendered).toContain("</anic-wiki-recall>");
    index.close();
  });
});

describe("compiler, validation & lint", () => {
  it("compiles deterministic page proposals for create/update and chunks", async () => {
    const wiki = new MemoryWikiStore([makePage("existing-page", { title: "已存在" })]);
    await wiki.writeIndex("# Index\n\n- [[existing-page]] 已存在\n");
    const saved: ProposalRecord[] = [];
    const proposals = {
      save: async (p: ProposalRecord) => {
        saved.push(p);
      },
    } as unknown as ProposalStore;
    const errorBook = new ErrorBookStore();
    let n = 0;
    const compiler = new CompilerEngine({
      wiki,
      proposals,
      errorBook,
      now,
      idFactory: (p) => `${p}-${++n}`,
    });
    const docId = "a".repeat(16);
    const res = await compiler.compile({
      summary: "知识库 主题摘要",
      evidence: [{ docId, chunkId: 0, content: "  证据   内容  ", headingPath: "H" }],
      targetPageId: "new-page",
      title: "新页面",
      aliases: ["np"],
      tags: ["t"],
      relatedPageIds: ["existing-page", "missing-page", "new-page"],
    });
    expect(res.ok).toBe(true);
    expect(res.proposal?.kind).toBe("page");
    expect(res.proposal?.sources).toEqual([`${docId}#0`]);
    expect(res.proposal?.patch.body).toContain("## Key Facts");
    expect(res.proposal?.patch.body).toContain("[[existing-page]]");
    expect(res.proposal?.patch.body).not.toContain("missing-page");
    expect(res.proposal?.originRef).toHaveLength(16);
    expect(saved).toHaveLength(1);

    const upd = await compiler.compile({
      summary: "更新已有页面",
      targetPageId: "existing-page",
      evidence: [{ docId, chunkId: 1, content: "新事实" }],
    });
    expect(upd.ok).toBe(true);
    expect(upd.proposal?.patch.operation).toBe("update");
    expect(upd.proposal?.baseSha256).toBe((await wiki.getPage("existing-page"))?.sha256);

    const bare = await compiler.compile({});
    expect(bare.ok).toBe(false);
    expect(bare.validation.errors.some((e) => e.detail.includes("sources 为空"))).toBe(true);

    const summaryOnly = await compiler.compile({ summary: "中文主题\n第二行", type: "query" });
    expect(summaryOnly.ok).toBe(true);
    expect(summaryOnly.proposal?.targetPageId.startsWith("page-")).toBe(true);
    expect(summaryOnly.proposal?.patch.body).toContain("中文主题");
    expect(summaryOnly.proposal?.patch.type).toBe("query");

    const bad = await compiler.compile({ targetPageId: "Bad ID!", summary: "x" });
    expect(bad.ok).toBe(false);
    expect(bad.validation.errors.some((e) => e.errorType === "malformed_ref")).toBe(true);
    expect(errorBook.openCount()).toBeGreaterThan(0);

    const chunkIndex = {
      getChunk: async (_docId: string, chunkId: number) =>
        chunkId === 0 ? { content: "片段正文", contentHash: "h", headingPath: "H" } : undefined,
    };
    const fromChunks = await compiler.compileFromChunks({
      docId,
      chunkIds: [0, 1],
      summary: "来自片段",
      targetPageId: "from-chunks",
      wikiIndex: chunkIndex,
    });
    expect(fromChunks.ok).toBe(true);
    expect(fromChunks.proposal?.sources).toEqual([`${docId}#0`]);
    await expect(
      compiler.compileFromChunks({
        docId,
        chunkIds: [9],
        summary: "x",
        targetPageId: "missing-chunks",
        wikiIndex: chunkIndex,
      }),
    ).rejects.toMatchObject({ code: "AW_NOT_FOUND" });
    const emptyChunks = await compiler.compileFromChunks({
      docId,
      chunkIds: [],
      summary: "无片段但有摘要",
      targetPageId: "empty-chunks",
      wikiIndex: chunkIndex,
    });
    expect(emptyChunks.ok).toBe(true);
    expect(emptyChunks.proposal?.patch.type).toBe("query");
  });

  it("scopes auto-generated compile slugs per knowledge base and sanitizes inputs", async () => {
    const pages = [
      makePage("deploy-guide", { kbId: "general", summary: "通用部署" }),
      makePage("deploy-guide-experience", { kbId: "experience", summary: "经验部署" }),
    ];
    const wiki = new MemoryWikiStore(pages);
    const saved: ProposalRecord[] = [];
    const compiler = new CompilerEngine({
      wiki,
      proposals: {
        save: async (p: ProposalRecord) => {
          saved.push(p);
        },
      } as unknown as ProposalStore,
      errorBook: new ErrorBookStore(),
      now,
      idFactory: (p) => `${p}-kb-1`,
      defaultKbId: () => "general",
    });
    const exp = await compiler.compile({
      title: "Deploy Guide",
      summary: "经验部署指南",
      type: "query",
      kbId: "experience",
    });
    expect(exp.ok).toBe(true);
    expect(exp.proposal?.targetPageId).toBe("deploy-guide-experience");
    expect(exp.proposal?.patch.operation).toBe("update");
    expect(exp.proposal?.kbId).toBe("experience");
    const gen = await compiler.compile({
      title: "Deploy Guide",
      summary: "通用部署指南",
      type: "query",
      kbId: "general",
    });
    expect(gen.proposal?.targetPageId).toBe("deploy-guide");
    expect(gen.proposal?.patch.operation).toBe("update");
    expect(gen.proposal?.kbId).toBe("general");
    const proj = await compiler.compile({
      title: "Deploy Guide",
      summary: "项目部署指南",
      type: "query",
      kbId: "project",
    });
    expect(proj.proposal?.targetPageId).toBe("deploy-guide-project");
    expect(proj.proposal?.patch.operation).toBe("create");
    expect(proj.proposal?.kbId).toBe("project");
    const moved = await compiler.compile({
      title: "Other",
      targetPageId: "deploy-guide",
      summary: "显式迁移",
      type: "query",
      kbId: "project",
    });
    expect(moved.proposal?.targetPageId).toBe("deploy-guide");
    expect(moved.proposal?.kbId).toBe("project");
    expect(moved.proposal?.patch.operation).toBe("update");

    const sanitized = await compiler.compile({
      title: "Deploy\nGuide",
      summary: "输入净化",
      type: "query",
      kbId: "project",
      aliases: [" a\nb ", "a b", "x".repeat(100)],
      tags: Array.from({ length: 25 }, (_, i) => `t${i}`),
    });
    expect(sanitized.ok).toBe(true);
    expect(sanitized.proposal?.targetPageId).toBe("deploy-guide-project");
    expect(sanitized.proposal?.patch.title).toBe("Deploy Guide");
    expect(sanitized.proposal?.patch.aliases).toHaveLength(2);
    expect(sanitized.proposal?.patch.aliases?.[0]).toBe("a b");
    expect(sanitized.proposal?.patch.tags).toHaveLength(20);

    const dirty = await compiler.compile({
      targetPageId: "dirty-page",
      title: "Bad <system-reminder>x</system-reminder>\n## Injected",
      summary: "摘要",
      type: "query",
    });
    expect(dirty.ok).toBe(true);
    expect(dirty.proposal?.patch.title).not.toMatch(/[\r\n\t]/);
    expect(dirty.proposal?.patch.title).not.toContain("system-reminder");
    expect(saved.length).toBeGreaterThan(0);

    const hashId = resolveAutoCompilePageId("deploy-guide", "project", [
      { pageId: "deploy-guide", kbId: "general", type: "concept" },
      { pageId: "deploy-guide-project", kbId: "experience", type: "concept" },
    ]);
    expect(hashId).toMatch(/^deploy-guide-[a-f0-9]{6}$/);
    expect(
      resolveAutoCompilePageId("deploy-guide", "general", [
        { pageId: "deploy-guide", type: "concept" },
      ]),
    ).toBe("deploy-guide");
  });

  it("validates all draft failure modes and renders frontmatter", async () => {
    const body = "## Key Facts\n\n- 见 [[missing-link]]\n";
    const draft = {
      pageId: "bad id!",
      title: " ",
      type: "bogus" as "concept",
      body: `${body}${"x".repeat(MAX_PAGE_BYTES)}`,
      sources: [
        "badref",
        "[[missing-link]]",
        "[[known]]",
        `${"b".repeat(16)}#0`,
        `${"c".repeat(16)}#1@deadbeefdeadbeef`,
      ],
    };
    const issues = await validatePageDraft(draft, {
      allPageIds: ["known"],
      indexContent: "# Index without entry",
      baseSha256: "old",
      currentSha256: "new",
      checkSource: async (_d, chunkId) => chunkId === 0,
    });
    const types = new Set(issues.map((i) => i.errorType));
    for (const t of [
      "malformed_ref",
      "incomplete_page",
      "dangling_link",
      "stale_source",
      "unseen_overwrite",
      "index_inconsistent",
    ]) {
      expect(types.has(t as never)).toBe(true);
    }
    const missingTarget = await validatePageDraft(
      {
        pageId: "ok-page",
        title: "T",
        type: "concept",
        body: "## Key Facts",
        sources: ["[[ok-page]]"],
      },
      { baseSha256: "base", currentSha256: null },
    );
    expect(missingTarget.some((i) => i.detail.includes("目标页面不存在"))).toBe(true);
    const createConflict = await validatePageDraft(
      {
        pageId: "ok-page",
        title: "T",
        type: "concept",
        body: "## Key Facts",
        sources: ["[[ok-page]]"],
      },
      { baseSha256: null, currentSha256: "cur" },
    );
    expect(createConflict.some((i) => i.detail.includes("新建提案与已存在页面冲突"))).toBe(true);
    const daily = await validatePageDraft(
      { pageId: "daily-2026-12-17", title: "D", type: "daily", body: "无节", sources: [] },
      {},
    );
    expect(daily).toEqual([]);
    const badMeta = await validatePageDraft(
      {
        pageId: "meta-page",
        kbId: "Bad KB!",
        title: "T\nX",
        type: "query",
        body: "无节",
        sources: [],
      },
      {},
    );
    expect(badMeta.some((i) => i.detail.includes("kbId 非法"))).toBe(true);
    expect(badMeta.some((i) => i.detail.includes("title 含控制字符"))).toBe(true);

    const md = renderPageMarkdown(
      { pageId: "p-1", title: "T", type: "concept", body: "## Key Facts\n", sources: ["[[p-1]]"] },
      NOW.toISOString(),
    );
    const parsed = parseFrontmatter(md);
    expect(parsed.data.pageId).toBe("p-1");
    expect(pageContentHash(md)).toBe(sha256Hex("## Key Facts\n"));
    expect(REF_RE.test(`${"a".repeat(16)}#0@${"b".repeat(16)}`)).toBe(true);
    expect(REF_RE.test("not-a-ref")).toBe(false);
    // frontmatter 边界：BOM/无 frontmatter/损坏/注释/标量/引号/行内数组
    expect(parseFrontmatter("plain").data).toEqual({});
    expect(
      parseFrontmatter(
        "\ufeff---\n# c\nflag: true\nnil: ~\nq: 'it''s'\narr: [a, \"b\", 3]\nbad: \"unterminated\n---\nbody",
      ).data.flag,
    ).toBe(true);
    expect(parseFrontmatter("---\nnoClose: 1\n").data).toEqual({});
    expect(
      parseFrontmatter("---\nflag: false\nnum: -1.5\nempty: [ ]\nlist: [x, y]\n---\nB").data.num,
    ).toBe(-1.5);
    expect(
      serializeFrontmatter(
        { a: 1, b: "x", c: true, d: null, e: { k: 1 }, z: [1, "q"] },
        "\n\nbody\n\n",
      ),
    ).toContain('z: [1, "q"]');
    expect(truncateSafe("😀😀", 2, "…")).toBe("…");
    expect(truncateSafe("abc", 0)).toBe("");
    expect(truncateHeadTail("abcdefgh", 3)).toBe("abc");
    expect(truncateHeadTail("abc", 10)).toBe("abc");
    expect(truncateHeadTail("abcdef", 2)).toBe("ab");
    expect(truncateHeadTail("abcdef", 99)).toBe("abcdef");
    expect(
      sanitizeUntrusted(
        "system: x\n<system-reminder>bad</system-reminder> <|tool|>\r\n\n\n\nend  ",
      ),
    ).toContain("[filtered]");
    expect(sanitizeUntrusted(123 as unknown as string)).toBe("");
  });

  it("lints valid and broken vaults, tracks stale sources and index consistency", async () => {
    const text = "# 文档\n\n## 节\n\n知识库正文内容。";
    const docId = "d".repeat(16);
    const chunkHash = sha256Hex(text);
    const index = new MemoryLexicalIndex();
    await index.open();
    await index.replaceDocument(
      {
        docId,
        sourcePath: "/tmp/x.md",
        sourceName: "x.md",
        sha256: sha256Hex(text),
        byteSize: Buffer.byteLength(text),
        chunks: [
          {
            ordinal: 0,
            headingPath: "节",
            content: text,
            contentHash: chunkHash,
            start: 0,
            end: text.length,
          },
        ],
      },
      NOW.toISOString(),
    );
    const goodBody =
      "## Key Facts\n\n- 事实 [[other-page]]\n\n## Related Pages\n\n## Related Sources\n";
    const good = makePage("good-page", {
      body: goodBody,
      sources: [`${docId}#0@${chunkHash.slice(0, 16)}`],
    });
    const brokenBody = "## Related Pages\n\n- [[ghost-page]]\n";
    const broken = makePage("broken-page", {
      body: brokenBody,
      contentHash: "wrong-hash",
      sources: [`${docId}#0@deadbeefdeadbeef`, `${docId}#9`],
    });
    const wiki = {
      listPages: async () => [good, broken],
      readIndex: async () => "# Index\n\n- [[good-page]]\n",
    } as unknown as WikiStore;
    const errorBook = new ErrorBookStore();
    const res = await lintVault({ wiki, index, errorBook, now });
    expect(res.ok).toBe(false);
    expect(res.pages).toBe(2);
    expect(res.staleSourceCount).toBeGreaterThanOrEqual(2);
    expect(res.issues.some((i) => i.detail.includes("contentHash"))).toBe(true);
    expect(res.issues.some((i) => i.errorType === "dangling_link")).toBe(true);
    expect(res.issues.some((i) => i.errorType === "index_inconsistent")).toBe(true);
    expect(res.errorBookOpen).toBeGreaterThan(0);
    expect(errorBook.list().length).toBeGreaterThan(0);

    const other = makePage("other-page", {
      body: "## Key Facts\n\n- 其他\n\n## Related Pages\n\n- [[good-page]]\n\n## Related Sources\n",
      sources: ["[[good-page]]"],
    });
    const cleanWiki = {
      listPages: async () => [good, other],
      readIndex: async () => "# Index\n\n- [[good-page]]\n- [[other-page]]\n",
    } as unknown as WikiStore;
    const clean = await lintVault({ wiki: cleanWiki, index, now });
    expect(clean.ok).toBe(true);
    const noIndex = await lintVault({
      wiki: { listPages: async () => [], readIndex: async () => undefined } as unknown as WikiStore,
      now,
    });
    expect(noIndex.ok).toBe(true);
    index.close();
  });
});

describe("governance & sanitize extras", () => {
  it("records redacted feedback with capped history and emits events", () => {
    const events: Array<Record<string, unknown>> = [];
    const gov = new GovernanceEngine(now, (e) =>
      events.push(e as unknown as Record<string, unknown>),
    );
    const rec = gov.recordFeedback("wrong", "C:/Users/alice/secret.txt", "联系 me@example.com");
    expect(rec.kind).toBe("wrong");
    expect(rec.targetId).not.toContain("alice");
    expect(rec.noteHash).toMatch(/^[a-f0-9]+$/);
    for (let i = 0; i < 502; i += 1) gov.recordFeedback("missing", `target-${i}`);
    expect(gov.listFeedback()).toHaveLength(500);
    expect(gov.listFeedback()[0]?.targetId).not.toBe(rec.targetId);
    expect(events.length).toBe(503);
    const copy = gov.listFeedback();
    copy[0]!.targetId = "mutated";
    expect(gov.listFeedback()[0]?.targetId).not.toBe("mutated");
  });

  it("covers recall default router and date-independent snapshot helpers", async () => {
    const index = new MemoryLexicalIndex();
    await index.open();
    const wiki = new MemoryWikiStore([]);
    const cfg = normalizeConfig({}).cfg;
    const engine = new RecallEngine({ index, wiki, config: cfg });
    const outer = new HeuristicRouter("evidence");
    const engine2 = new RecallEngine({ index, wiki, config: cfg, router: outer });
    expect(engine2.getRouter()).toBe(outer);
    const res = await engine.recall({ query: "任意" });
    expect(res.trace.turn).toBe(0);
    expect(res.trace.sessionHash).toBe("");
    expect(renderRecallMessage(res.plan, new Map(), "x").startsWith("<anic-wiki-recall")).toBe(
      true,
    );
    expect(typeof NOW.toISOString()).toBe("string");
    index.close();
  });
});
