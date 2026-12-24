/**
 * 审计加固单测（引擎/边界）：配置规范化与别名、向量混合检索降级、Wiki 多路检索、召回热路由、编译来源哈希、捕获字节预算、嵌入缓存、Origin 校验。
 */
import { describe, expect, it } from "vite-plus/test";
import type { IncomingMessage } from "node:http";
import { createLiveConfig, normalizeConfig } from "../../src/config";
import { NoneVectorLane } from "../../src/adapters/none-vector-lane";
import { MemoryLexicalIndex } from "../../src/adapters/memory-lexical-index";
import { MemoryWikiStore } from "../../src/adapters/memory-wiki-store";
import { createEmbeddingVectorLane } from "../../src/adapters/embedding-lane";
import { searchEvidenceHybrid } from "../../src/engines/evidence-search";
import { searchWikiPages } from "../../src/engines/wiki-search";
import { RecallEngine } from "../../src/engines/recall";
import { truncateCapture } from "../../src/engines/capture-queue";
import { CompilerEngine, validatePageDraft } from "../../src/engines/compiler";
import { isCrossSite } from "../../src/host/web-routes";
import { sha256Hex } from "../../src/core/hash";
import type {
  DocumentInput,
  LexicalIndex,
  PageRecord,
  ProposalRecord,
  VectorLane,
} from "../../src/contracts/ports";
import type { ProposalStore } from "../../src/stores/proposal-store";

const NOW = new Date("2026-12-19T08:00:00.000Z");
const DOC_ID = "a".repeat(16);

function makeDoc(chunks: Array<{ headingPath: string; content: string }>): DocumentInput {
  let offset = 0;
  return {
    docId: DOC_ID,
    sourcePath: "/tmp/vector.md",
    sourceName: "vector.md",
    sha256: sha256Hex(chunks.map((c) => c.content).join("\n")),
    byteSize: chunks.reduce((sum, c) => sum + Buffer.byteLength(c.content), 0),
    chunks: chunks.map((c, ordinal) => {
      const start = offset;
      offset += c.content.length + 1;
      return {
        ordinal,
        headingPath: c.headingPath,
        content: c.content,
        contentHash: sha256Hex(c.content),
        start,
        end: start + c.content.length,
      };
    }),
  };
}

function page(pageId: string, overrides: Partial<PageRecord> = {}): PageRecord {
  const body = overrides.body ?? "## Key Facts\n\n- 事实\n";
  return {
    pageId,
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

describe("config canonical fields & alias", () => {
  it("normalizes governance/observability/audit and supports legacy alias", () => {
    const bad = normalizeConfig({
      governance: { approvalRequired: false, proposalRetentionDays: 0, proposalMaxCount: 9999 },
      observability: { enabled: "yes", sessionRecords: false },
      ui: { routePrefix: "/api/ok/" },
    });
    expect(bad.cfg.governance).toEqual({
      approvalRequired: true,
      proposalRetentionDays: 7,
      proposalMaxCount: 50,
    });
    expect(bad.cfg.observability).toEqual({ enabled: true, retentionDays: 30 });
    expect(bad.cfg.audit.sessionRecords).toBe(false);
    expect(bad.cfg.ui.routePrefix).toBe("/api/ok");
    expect(bad.degraded).toEqual(
      expect.arrayContaining([
        "config:governance.approvalRequired",
        "config:governance.proposalRetentionDays",
        "config:governance.proposalMaxCount",
        "config:observability.enabled",
      ]),
    );
    expect(
      normalizeConfig({ observability: { sessionRecords: false } }).cfg.audit.sessionRecords,
    ).toBe(false);
    expect(
      normalizeConfig({ observability: { sessionRecords: false }, audit: { sessionRecords: true } })
        .cfg.audit.sessionRecords,
    ).toBe(true);
    const flags = normalizeConfig({});
    expect(flags.cfg.governance.approvalRequired).toBe(true);
    expect(flags.cfg.audit.sessionRecords).toBe(true);
    expect(flags.degraded).toEqual([]);
  });

  it("validates UI route prefix and refresh/max ranges with 0 as polling-off", () => {
    const fallbackUi = normalizeConfig({}).cfg.ui;
    const zero = normalizeConfig({ ui: { refreshIntervalMs: 0 } });
    expect(zero.cfg.ui.refreshIntervalMs).toBe(0);
    expect(zero.degraded).toEqual([]);
    const bounds = normalizeConfig({ ui: { refreshIntervalMs: 500, maxSearchResults: 10 } });
    expect(bounds.cfg.ui.refreshIntervalMs).toBe(500);
    expect(bounds.cfg.ui.maxSearchResults).toBe(10);
    expect(bounds.degraded).toEqual([]);
    const bad = normalizeConfig({
      ui: { routePrefix: "//", refreshIntervalMs: 499, maxSearchResults: 0 },
    });
    expect(bad.cfg.ui.routePrefix).toBe(fallbackUi.routePrefix);
    expect(bad.cfg.ui.refreshIntervalMs).toBe(5000);
    expect(bad.cfg.ui.maxSearchResults).toBe(10);
    expect(bad.degraded).toEqual(
      expect.arrayContaining([
        "config:ui.routePrefix",
        "config:ui.refreshIntervalMs",
        "config:ui.maxSearchResults",
      ]),
    );
    const high = normalizeConfig({ ui: { refreshIntervalMs: 60001, maxSearchResults: 11 } });
    expect(high.cfg.ui.refreshIntervalMs).toBe(5000);
    expect(high.cfg.ui.maxSearchResults).toBe(10);
    expect(high.degraded).toEqual(
      expect.arrayContaining(["config:ui.refreshIntervalMs", "config:ui.maxSearchResults"]),
    );
    const decimal = normalizeConfig({
      ui: { refreshIntervalMs: 1000.5, maxSearchResults: 3.5, routePrefix: "//evil/api" },
    });
    expect(decimal.cfg.ui.refreshIntervalMs).toBe(5000);
    expect(decimal.cfg.ui.maxSearchResults).toBe(10);
    expect(decimal.cfg.ui.routePrefix).toBe(fallbackUi.routePrefix);
    expect(decimal.degraded).toEqual(
      expect.arrayContaining([
        "config:ui.refreshIntervalMs",
        "config:ui.maxSearchResults",
        "config:ui.routePrefix",
      ]),
    );
  });
});

describe("evidence hybrid retrieval", () => {
  it("fuses vector-only hits, degrades on lane failure, and respects lexical mode", async () => {
    const index = new MemoryLexicalIndex();
    await index.open();
    await index.replaceDocument(
      makeDoc([
        { headingPath: "A", content: "知识图谱 基础片段" },
        { headingPath: "B", content: "向量独有片段 语义近邻" },
        { headingPath: "C", content: "知识图谱 补充片段" },
      ]),
      NOW.toISOString(),
    );
    const autoConfig = normalizeConfig({ evidence: { vector: { enabled: true } } }).cfg;
    const lexicalConfig = normalizeConfig({}).cfg;
    let laneCalls = 0;
    const lane: VectorLane = {
      kind: "embedding",
      search: async () => {
        laneCalls += 1;
        return [
          { docId: DOC_ID, chunkId: 1, score: 0.99 },
          { docId: DOC_ID, chunkId: 0, score: 0.8 },
        ];
      },
    };
    const hybrid = await searchEvidenceHybrid(
      { index, vectorLane: lane, config: autoConfig },
      "知识图谱",
      { topK: 3, mode: "hybrid" },
    );
    expect(hybrid.degraded).toBe(false);
    expect(hybrid.dto.degradedReasons).toEqual([]);
    expect(hybrid.dto.items.map((i) => i.chunkId)).toContain(1);
    const vectorOnly = hybrid.dto.items.find((i) => i.chunkId === 1);
    expect(vectorOnly?.snippet).toContain("向量独有片段");
    expect(vectorOnly?.headingPath).toBe("B");

    const beforeLexicalCalls = laneCalls;
    const lexical = await searchEvidenceHybrid(
      { index, vectorLane: lane, config: autoConfig },
      "知识图谱",
      { topK: 1, mode: "lexical" },
    );
    expect(laneCalls).toBe(beforeLexicalCalls);
    expect(lexical.degraded).toBe(false);
    expect(lexical.dto.items).toHaveLength(1);
    expect(lexical.dto.truncated).toBe(true);

    const disabled = await searchEvidenceHybrid(
      { index, vectorLane: lane, config: lexicalConfig },
      "知识图谱",
      { topK: 3, mode: "auto" },
    );
    expect(laneCalls).toBe(beforeLexicalCalls);
    expect(disabled.degraded).toBe(false);

    const broken: VectorLane = {
      kind: "embedding",
      search: async () => {
        throw new Error("embedding service down");
      },
    };
    const failed = await searchEvidenceHybrid(
      { index, vectorLane: broken, config: autoConfig },
      "知识图谱",
      { topK: 3, mode: "auto" },
    );
    expect(failed.degraded).toBe(true);
    expect(failed.dto.degradedReasons).toEqual(["vector"]);
    expect(failed.dto.items.length).toBeGreaterThan(0);

    const none = await searchEvidenceHybrid(
      { index, vectorLane: new NoneVectorLane(), config: autoConfig },
      "知识图谱",
      { topK: 3, mode: "hybrid" },
    );
    expect(none.degraded).toBe(true);
    expect(none.dto.degradedReasons).toEqual(["vector"]);

    const vectorOnlyQuery = await searchEvidenceHybrid(
      { index, vectorLane: lane, config: autoConfig },
      "完全不存在词",
      { topK: 1, mode: "hybrid" },
    );
    expect(vectorOnlyQuery.dto.items[0]?.chunkId).toBe(1);
    index.close();
  });

  it("fails closed when vector hit metadata is missing or throws under filters", async () => {
    const index = new MemoryLexicalIndex();
    await index.open();
    await index.replaceDocument(
      makeDoc([{ headingPath: "A", content: "向量独有片段 语义近邻" }]),
      NOW.toISOString(),
    );
    const autoConfig = normalizeConfig({ evidence: { vector: { enabled: true } } }).cfg;
    const lane: VectorLane = {
      kind: "embedding",
      search: async () => [{ docId: DOC_ID, chunkId: 0, score: 0.99 }],
    };
    const missingMeta = new Proxy(index, {
      get(target, prop, receiver) {
        if (prop === "getDocument") return async () => undefined;
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as unknown as LexicalIndex;
    const throwingMeta = new Proxy(index, {
      get(target, prop, receiver) {
        if (prop === "getDocument") {
          return async () => {
            throw new Error("metadata unavailable");
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as unknown as LexicalIndex;
    for (const filteredIndex of [missingMeta, throwingMeta]) {
      const result = await searchEvidenceHybrid(
        { index: filteredIndex, vectorLane: lane, config: autoConfig },
        "知识图谱",
        { topK: 3, mode: "hybrid", kbIds: ["general"], sourceTypes: ["file"] },
      );
      expect(result.degraded).toBe(false);
      expect(result.dto.degradedReasons).toEqual([]);
      expect(result.dto.items).toEqual([]);
    }
    index.close();
  });

  it("isolates malformed vector hits instead of dropping the whole lane", async () => {
    const index = new MemoryLexicalIndex();
    await index.open();
    await index.replaceDocument(
      makeDoc([{ headingPath: "A", content: "向量独有片段 语义近邻" }]),
      NOW.toISOString(),
    );
    const autoConfig = normalizeConfig({ evidence: { vector: { enabled: true } } }).cfg;
    const lane: VectorLane = {
      kind: "embedding",
      search: async () =>
        [
          null,
          { docId: DOC_ID, chunkId: 0, score: 0.99 },
          { docId: DOC_ID, chunkId: -1, score: 1 },
          { docId: "", chunkId: 0, score: 1 },
          { docId: DOC_ID, chunkId: 0, score: Number.NaN },
        ] as unknown as Array<{ docId: string; chunkId: number; score: number }>,
    };
    const result = await searchEvidenceHybrid(
      { index, vectorLane: lane, config: autoConfig },
      "知识图谱",
      { topK: 3, mode: "hybrid" },
    );
    expect(result.degraded).toBe(false);
    expect(result.dto.degradedReasons).toEqual([]);
    expect(result.dto.items.map((i) => i.chunkId)).toEqual([0]);

    const nonArray: VectorLane = {
      kind: "embedding",
      search: async () =>
        null as unknown as Array<{ docId: string; chunkId: number; score: number }>,
    };
    const failed = await searchEvidenceHybrid(
      { index, vectorLane: nonArray, config: autoConfig },
      "知识图谱",
      { topK: 3, mode: "hybrid" },
    );
    expect(failed.degraded).toBe(true);
    expect(failed.dto.degradedReasons).toEqual(["vector"]);
    index.close();
  });

  it("caches embeddings by content hash and re-embeds changed chunk content", async () => {
    const chunks = [
      { docId: DOC_ID, chunkId: 0, content: "甲内容" },
      { docId: DOC_ID, chunkId: 1, content: "乙内容" },
    ];
    let queryEmbeds = 0;
    let chunkEmbeds = 0;
    const lane = createEmbeddingVectorLane({
      maxCacheEntries: 10,
      embed: async (text) => {
        if (text === "查询词") {
          queryEmbeds += 1;
          return [1, 0];
        }
        chunkEmbeds += 1;
        return text.startsWith("甲") ? [1, 0] : [0, 1];
      },
      source: { listChunks: async () => chunks },
    });
    const first = await lane.search("查询词", 2);
    expect(first[0]?.chunkId).toBe(0);
    expect(queryEmbeds).toBe(1);
    expect(chunkEmbeds).toBe(2);
    await lane.search("查询词", 2);
    expect(queryEmbeds).toBe(2);
    expect(chunkEmbeds).toBe(2);
    chunks[0]!.content = "甲内容已更新";
    await lane.search("查询词", 2);
    expect(queryEmbeds).toBe(3);
    expect(chunkEmbeds).toBe(3);
    lane.invalidate();
    await lane.search("查询词", 2);
    expect(chunkEmbeds).toBe(5);
  });
});

describe("wiki search, recall hot route & compiler hash refs", () => {
  it("fuses keyword, graph, temporal and evidence lanes with total count", () => {
    const pages = [
      page("page-a", {
        title: "知识库预算",
        summary: "知识库预算与证据检索",
        body: "## Key Facts\n\n- 知识库预算见 [[page-b]]\n",
        sources: [`${DOC_ID}#0`],
        updated: "2026-12-17T00:00:00.000Z",
      }),
      page("page-b", {
        title: "关联页面",
        summary: "关联页面",
        body: "## Key Facts\n\n- 链接回 [[page-a]]\n",
        updated: "2026-12-17T00:00:00.000Z",
      }),
      page("page-c", {
        title: "今日记录",
        summary: "无关内容",
        body: "## Key Facts\n\n- 今日记录\n",
        updated: "2026-12-19T00:00:00.000Z",
      }),
    ];
    const res = searchWikiPages({
      query: "知识库 最近 预算",
      pages,
      topK: 2,
      temporalOn: true,
      evidenceMeta: [{ id: `${DOC_ID}#0`, score: 0.9 }],
      nowMs: NOW.getTime(),
    });
    expect(res.items[0]?.pageId).toBe("page-a");
    expect(res.items).toHaveLength(2);
    expect(res.items.map((i) => i.pageId)).toContain("page-b");
    expect(res.total).toBeGreaterThanOrEqual(2);
    expect(res.lines.get("page-a")?.line).toContain("[[page-a]]");
    expect(res.candidates).toHaveLength(2);
    expect(res.candidates[0]?.lane).toBe("rrf");
  });

  it("re-reads volatile recall route each turn", async () => {
    const index = new MemoryLexicalIndex();
    await index.open();
    await index.replaceDocument(
      makeDoc([{ headingPath: "A", content: "知识图谱 需要证据检索" }]),
      NOW.toISOString(),
    );
    const wiki = new MemoryWikiStore([
      page("kb-page", { title: "知识图谱如何工作", summary: "知识图谱 工作方式" }),
    ]);
    let route: "auto" | "evidence" | "wiki" | "both" = "evidence";
    const live = createLiveConfig({ recall: { route: { get: () => route } } });
    let seq = 0;
    const recall = new RecallEngine({
      index,
      wiki,
      config: live.config,
      now: () => NOW,
      idFactory: (p) => `${p}-${++seq}`,
    });
    const first = await recall.recall({ query: "知识图谱 如何工作", turn: 1 });
    expect(first.trace.route).toBe("evidence");
    expect(first.evidenceItems.length).toBeGreaterThan(0);
    expect(first.wikiItems).toHaveLength(0);
    route = "wiki";
    const second = await recall.recall({ query: "知识图谱 如何工作", turn: 2 });
    expect(second.trace.route).toBe("wiki");
    expect(second.evidenceItems).toHaveLength(0);
    expect(second.wikiItems.length).toBeGreaterThan(0);
    expect(second.trace.degraded).toBe(false);
    const wikiSearch = await recall.searchWiki("知识图谱 如何工作", {
      topK: 1,
      pages: await wiki.listPages(),
    });
    expect(wikiSearch.items).toHaveLength(1);
    expect(wikiSearch.total).toBeGreaterThanOrEqual(1);
    expect(wikiSearch.degraded).toBe(false);
    index.close();
  });

  it("emits content-hash refs and validates stale sources", async () => {
    const wiki = new MemoryWikiStore([]);
    await wiki.writeIndex("# Index\n\n");
    const saved: ProposalRecord[] = [];
    const proposals = {
      save: async (p: ProposalRecord) => {
        saved.push(p);
      },
    } as unknown as ProposalStore;
    const compiler = new CompilerEngine({ wiki, proposals, now: () => NOW, idFactory: (p) => p });
    const content = "证据片段正文";
    const hash = sha256Hex(content);
    const compiled = await compiler.compile({
      summary: "哈希引用",
      targetPageId: "hash-page",
      evidence: [{ docId: DOC_ID, chunkId: 0, content, contentHash: hash }],
    });
    expect(compiled.ok).toBe(true);
    const ref = `${DOC_ID}#0@${hash.slice(0, 16)}`;
    expect(compiled.proposal?.sources).toEqual([ref]);
    expect(saved).toHaveLength(1);
    const fromChunks = await compiler.compileFromChunks({
      docId: DOC_ID,
      chunkIds: [0],
      summary: "从片段编译",
      targetPageId: "hash-chunk-page",
      wikiIndex: { getChunk: async () => ({ content, contentHash: hash, headingPath: "H" }) },
    });
    expect(fromChunks.proposal?.sources).toEqual([ref]);

    const draft = {
      pageId: "hash-page",
      title: "哈希引用",
      type: "concept" as const,
      body: compiled.proposal?.patch.body ?? "",
      sources: [ref],
    };
    expect(
      await validatePageDraft(draft, {
        allPageIds: ["hash-page"],
        checkSource: (docId, chunkId, expectedHash) =>
          docId === DOC_ID && chunkId === 0 && expectedHash === hash.slice(0, 16),
      }),
    ).toEqual([]);
    const stale = await validatePageDraft(draft, {
      allPageIds: ["hash-page"],
      checkSource: () => false,
    });
    expect(stale).toHaveLength(1);
    expect(stale[0]?.errorType).toBe("stale_source");
  });
});

describe("capture byte budget & web origin guard", () => {
  it("keeps user and assistant UTF-8 totals within 4096 bytes", () => {
    const both = truncateCapture("😀".repeat(800), "中".repeat(2400));
    expect(both.truncated).toBe(true);
    const uBytes = Buffer.byteLength(both.userText, "utf8");
    const aBytes = Buffer.byteLength(both.assistantText, "utf8");
    expect(uBytes).toBeGreaterThan(0);
    expect(aBytes).toBeGreaterThan(0);
    expect(uBytes).toBeLessThanOrEqual(4096);
    expect(aBytes).toBeLessThanOrEqual(4096);
    expect(uBytes + aBytes).toBeLessThanOrEqual(4096);

    const smallUser = truncateCapture("hi", "中".repeat(2400));
    expect(smallUser.truncated).toBe(true);
    expect(smallUser.userText).toBe("hi");
    expect(
      Buffer.byteLength(smallUser.userText) + Buffer.byteLength(smallUser.assistantText),
    ).toBeLessThanOrEqual(4096);
    expect(smallUser.assistantText).toContain("…");

    const smallAssistant = truncateCapture("中".repeat(800), "ok");
    expect(smallAssistant.assistantText).toBe("ok");
    expect(
      Buffer.byteLength(smallAssistant.userText) + Buffer.byteLength(smallAssistant.assistantText),
    ).toBeLessThanOrEqual(4096);
    const empty = truncateCapture("   ", "  ok  ");
    expect(empty).toEqual({ userText: "", assistantText: "ok", truncated: false });
  });

  it("rejects Origin: null, missing host and mismatched hosts", () => {
    const req = (headers: Record<string, string>): IncomingMessage =>
      ({ headers }) as unknown as IncomingMessage;
    expect(isCrossSite(req({ origin: "null", host: "localhost:1234" }))).toBe(true);
    expect(isCrossSite(req({ origin: "http://localhost:1234" }))).toBe(true);
    expect(isCrossSite(req({ origin: "not a url", host: "localhost:1234" }))).toBe(true);
    expect(isCrossSite(req({ origin: "http://evil.example", host: "localhost:1234" }))).toBe(true);
    expect(isCrossSite(req({ origin: "http://localhost:1234", host: "localhost:1234" }))).toBe(
      false,
    );
    expect(isCrossSite(req({ "sec-fetch-site": "cross-site" }))).toBe(true);
    expect(isCrossSite(req({ "sec-fetch-site": "same-site" }))).toBe(true);
    expect(isCrossSite(req({ "sec-fetch-site": "same-origin" }))).toBe(false);
    expect(isCrossSite(req({ "sec-fetch-site": "none" }))).toBe(false);
    expect(isCrossSite(req({ "sec-fetch-site": "weird" }))).toBe(true);
    expect(isCrossSite(req({ origin: "http://LOCALHOST:1234", host: "LOCALHOST:1234" }))).toBe(
      false,
    );
    expect(isCrossSite(req({ origin: "http://localhost:80", host: "localhost" }))).toBe(false);
    expect(isCrossSite(req({ origin: "http://localhost:1234/", host: "localhost:1234" }))).toBe(
      true,
    );
    expect(isCrossSite(req({ origin: "http://localhost:1234/x", host: "localhost:1234" }))).toBe(
      true,
    );
    expect(isCrossSite(req({ origin: "http://user@localhost:1234", host: "localhost:1234" }))).toBe(
      true,
    );
    expect(isCrossSite(req({}))).toBe(false);
  });
});
