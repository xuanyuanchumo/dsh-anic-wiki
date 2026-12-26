/**
 * 引擎层单测：意图路由、召回多路融合与解释（从 engines-recall-compiler 按领域拆分）。
 */
import { describe, expect, it } from "vite-plus/test";
import { normalizeConfig } from "../../src/config";
import { RRF_WEIGHTS } from "../../src/contracts/constants";
import type { PageRecord } from "../../src/contracts/ports";
import { sha256Hex } from "../../src/core/hash";
import { MemoryLexicalIndex } from "../../src/adapters/memory-lexical-index";
import { MemoryWikiStore } from "../../src/adapters/memory-wiki-store";
import { HeuristicRouter } from "../../src/engines/intent-router";
import { RecallEngine, escapeForFts, renderRecallMessage } from "../../src/engines/recall";
import { explainRecall, lastRecallView } from "../../src/engines/explain";
const NOW = new Date("2026-12-17T08:00:00.000Z");
const now = () => NOW;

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

  it("honors traceCapacity and treats non-positive listTraces limits as empty", async () => {
    const index = new MemoryLexicalIndex();
    await index.open();
    const wiki = new MemoryWikiStore();
    const cfg = normalizeConfig({ recall: { route: "both" } }).cfg;
    const engine = new RecallEngine({ index, wiki, config: cfg, now, traceCapacity: 3 });
    for (let i = 0; i < 5; i += 1) await engine.recall({ query: `知识库 ${i}` });
    expect(engine.listTraces(50)).toHaveLength(3);
    expect(engine.listTraces(0)).toEqual([]);
    expect(engine.listTraces(-2)).toEqual([]);
    expect(engine.listTraces(Number.NaN)).toEqual([]);
    expect(engine.listTraces(1)).toHaveLength(1);
    index.close();
  });
});
