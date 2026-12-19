/**
 * 基准用例（PERF-01/02/05）：10k chunks 固定种子语料下的检索 Top5、pre-step 检索+预算、awiki_read 同层读取。
 * 由 scripts/bench-recall.mjs 调用；默认阈值宽松于文档上限并记录实测值，避免慢机抖动误报。
 */
import { describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import { MemoryLexicalIndex } from "../../src/adapters/memory-lexical-index";
import { arbitrateBudget } from "../../src/core/budget";
import { sha256Hex } from "../../src/core/hash";
import type { ChunkInput, DocumentInput } from "../../src/contracts/ports";

const DOCS = 200;
const CHUNKS_PER_DOC = 50;
const SEARCH_ITERS = 30;
const READ_ITERS = 30;
const TOPICS = [
  "证据预算 原文出处 检索",
  "知识编译 页面 校验 错误簿",
  "召回注入 预算 裁决",
  "来源溯源 sha256 摘要",
  "提案 审批 原子提交",
  "维基 链接 索引 一致性",
];

function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function p95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(sorted.length * 0.95) - 1)]!;
}

function makeCorpus(): DocumentInput[] {
  const rand = lcg(20261218);
  const docs: DocumentInput[] = [];
  for (let d = 0; d < DOCS; d += 1) {
    const docId = `bench-doc-${String(d).padStart(4, "0")}`;
    const chunks: ChunkInput[] = [];
    for (let c = 0; c < CHUNKS_PER_DOC; c += 1) {
      const topic = TOPICS[Math.floor(rand() * TOPICS.length)]!;
      const content = `${topic} 段落${d}-${c} 编号${Math.floor(rand() * 1e6)} 约束 要点`;
      const start = c * 400;
      chunks.push({
        ordinal: c,
        headingPath: `# ${topic} / 节 ${c}`,
        content,
        contentHash: sha256Hex(content),
        start,
        end: start + content.length,
      });
    }
    docs.push({
      docId,
      sourcePath: `fixtures/bench/${docId}.md`,
      sourceName: `${docId}.md`,
      sha256: sha256Hex(docId),
      byteSize: 9000,
      chunks,
    });
  }
  return docs;
}

describe.runIf(process.env.ANIC_BENCH === "1")("bench: 10k chunks recall", () => {
  it("records search/pre-step/read latency and memory growth", async () => {
    const memBefore = process.memoryUsage();
    const rssBefore = memBefore.rss;
    const corpus = makeCorpus();
    const index = new MemoryLexicalIndex();
    await index.open();
    const t0 = performance.now();
    for (let i = 0; i < corpus.length; i += 1) {
      await index.replaceDocument(corpus[i]!, "2026-12-18T00:00:00.000Z");
    }
    const buildMs = performance.now() - t0;
    expect(await index.chunkCount()).toBe(DOCS * CHUNKS_PER_DOC);

    const searchMs: number[] = [];
    const preStepMs: number[] = [];
    const shortSearchMs: number[] = [];
    const readMs: number[] = [];
    let hitsTotal = 0;
    // 预热 JIT 与 Map 查找路径，避免首轮编译开销污染 P95。
    for (let i = 0; i < 5; i += 1) {
      const warm = await index.search({
        query: `${TOPICS[i % TOPICS.length]!} 要点 约束`,
        topK: 5,
      });
      arbitrateBudget({
        route: "evidence",
        evidence: warm.map((h, rank) => ({
          id: `${h.docId}#${h.chunkId}`,
          score: h.score,
          text: h.content,
          rank,
          lane: "evidence",
        })),
        wiki: [],
        budget: { max: 1500, evidenceMax: 1100, wikiMax: 550 },
      });
      await index.search({
        query: Array.from(TOPICS[i % TOPICS.length]!)
          .slice(0, 2)
          .join(""),
        topK: 5,
      });
    }
    for (let i = 0; i < SEARCH_ITERS; i += 1) {
      const query = `${TOPICS[i % TOPICS.length]!} 要点 约束 ${i}`;
      const s0 = performance.now();
      const hits = await index.search({ query, topK: 5 });
      searchMs.push(performance.now() - s0);
      hitsTotal += hits.length;

      const p0 = performance.now();
      const preHits = await index.search({ query, topK: 5 });
      const plan = arbitrateBudget({
        route: "evidence",
        evidence: preHits.map((h, rank) => ({
          id: `${h.docId}#${h.chunkId}`,
          score: h.score,
          text: h.content,
          rank,
          lane: "evidence",
        })),
        wiki: [],
        budget: { max: 1500, evidenceMax: 1100, wikiMax: 550 },
      });
      preStepMs.push(performance.now() - p0);
      expect(plan.items.length).toBeGreaterThan(0);
    }
    for (let i = 0; i < SEARCH_ITERS; i += 1) {
      const shortQuery = Array.from(TOPICS[i % TOPICS.length]!)
        .slice(0, 2)
        .join("");
      const q0 = performance.now();
      const hits = await index.search({ query: shortQuery, topK: 5 });
      shortSearchMs.push(performance.now() - q0);
      expect(hits.length).toBeGreaterThan(0);
    }

    const firstDocId = corpus[0]!.docId;
    corpus.length = 0;
    const firstDoc = { docId: firstDocId };
    for (let i = 0; i < READ_ITERS; i += 1) {
      const r0 = performance.now();
      const chunk = await index.getChunk(firstDoc.docId, i % CHUNKS_PER_DOC);
      readMs.push(performance.now() - r0);
      expect(chunk).toBeDefined();
    }

    const memAfter = process.memoryUsage();
    const rssAfter = memAfter.rss;
    const metrics = {
      chunks: DOCS * CHUNKS_PER_DOC,
      docs: DOCS,
      buildMs: Number(buildMs.toFixed(2)),
      searchP95Ms: Number(p95(searchMs).toFixed(3)),
      preStepP95Ms: Number(p95(preStepMs).toFixed(3)),
      preStepMaxMs: Number(Math.max(...preStepMs).toFixed(3)),
      shortSearchP95Ms: Number(p95(shortSearchMs).toFixed(3)),
      readP95Ms: Number(p95(readMs).toFixed(4)),
      hitsTotal,
      rssBeforeMB: Number((rssBefore / 1048576).toFixed(1)),
      rssAfterMB: Number((rssAfter / 1048576).toFixed(1)),
      heapUsedAfterMB: Number((memAfter.heapUsed / 1048576).toFixed(1)),
      heapGrowthMB: Number(((memAfter.heapUsed - memBefore.heapUsed) / 1048576).toFixed(1)),
      node: process.version,
      platform: `${process.platform}-${process.arch}`,
    };
    console.log(`ANIC_BENCH ${JSON.stringify(metrics)}`);
    const out = process.env.ANIC_BENCH_OUT;
    if (out) await fs.writeFile(out, `${JSON.stringify(metrics, null, 2)}\n`, "utf8");

    expect(hitsTotal).toBeGreaterThan(0);
    expect(metrics.searchP95Ms).toBeLessThanOrEqual(80);
    expect(metrics.preStepP95Ms).toBeLessThanOrEqual(25);
    expect(metrics.preStepMaxMs).toBeLessThanOrEqual(40);
    expect(metrics.shortSearchP95Ms).toBeLessThanOrEqual(80);
    expect(metrics.readP95Ms).toBeLessThanOrEqual(25);
    // Vitest worker 的 RSS 含 V8 预留堆与运行时基线，数据驻留增量用 heapUsed 计量（预算 100 MB）。
    expect(metrics.heapGrowthMB).toBeLessThanOrEqual(100);

    if (process.env.ANIC_BENCH_MEMORY === "1") {
      const mem = process.memoryUsage();
      expect(mem.heapUsed).toBeLessThan(256 * 1048576);
    }
    index.close();
  });
});
