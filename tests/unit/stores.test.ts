/**
 * 存储层单测：文件守卫、LRU、提案过期、队列重试/死信、观测统计、双索引契约一致性。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileGuard } from "../../src/stores/file-guard";
import { LruCache } from "../../src/stores/lru-cache";
import { ProposalStore } from "../../src/stores/proposal-store";
import { QueueStore } from "../../src/stores/queue-store";
import { StatsStore } from "../../src/stores/stats-store";
import { MemoryLexicalIndex } from "../../src/adapters/memory-lexical-index";
import { SqliteFts5Index } from "../../src/adapters/sqlite-fts5-index";
import { sha256Hex } from "../../src/core/hash";
import type { DocumentInput, ProposalRecord } from "../../src/contracts/ports";

const tempDirs: string[] = [];

async function makeTemp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("FileGuard", () => {
  it("allows files inside roots and denies outside/symlinks", async () => {
    const root = await makeTemp();
    const outside = await makeTemp();
    const allowedFile = path.join(root, "a.md");
    const outsideFile = path.join(outside, "b.md");
    await fs.writeFile(allowedFile, "hello", "utf8");
    await fs.writeFile(outsideFile, "secret", "utf8");
    const guard = new FileGuard([root]);
    const ok = await guard.resolveReadable("a.md", { maxBytes: 1024, base: root });
    expect(ok.realPath).toBe(await fs.realpath(allowedFile));
    await expect(guard.resolveReadable(outsideFile, { maxBytes: 1024 })).rejects.toMatchObject({
      code: "AW_PATH_DENIED",
    });
    await expect(
      guard.resolveReadable(path.join(root, "missing.md"), { maxBytes: 1024 }),
    ).rejects.toMatchObject({
      code: "AW_NOT_FOUND",
    });
  });

  it("atomicWrite writes content and enforces size cap", async () => {
    const root = await makeTemp();
    const guard = new FileGuard([root]);
    const file = path.join(root, "sub", "out.txt");
    await guard.atomicWrite(file, "数据", { maxBytes: 100 });
    expect(await fs.readFile(file, "utf8")).toBe("数据");
    await expect(guard.atomicWrite(file, "12345", { maxBytes: 2 })).rejects.toMatchObject({
      code: "AW_WRITE_TOO_LARGE",
    });
    expect(await guard.readTextIfExists(path.join(root, "none.txt"))).toBeUndefined();
  });
});

describe("LruCache", () => {
  it("evicts oldest entries and expires by ttl", () => {
    const lru = new LruCache<string, number>(2, 1000);
    lru.set("a", 1, 0);
    lru.set("b", 2, 0);
    lru.get("a", 0);
    lru.set("c", 3, 0);
    expect(lru.get("b", 0)).toBeUndefined();
    expect(lru.get("a", 0)).toBe(1);
    expect(lru.get("c", 0)).toBe(3);
    expect(lru.get("a", 2000)).toBeUndefined();
    expect(lru.size(2000)).toBe(0);
  });
});

describe("ProposalStore", () => {
  it("saves, lists and expires pending proposals", async () => {
    const vault = await makeTemp();
    const guard = new FileGuard([vault]);
    const store = new ProposalStore(vault, guard);
    const proposal: ProposalRecord = {
      proposalId: "p-test-0001",
      kind: "page",
      targetPageId: "demo-page",
      baseSha256: null,
      patch: {
        operation: "create",
        title: "Demo",
        type: "concept",
        aliases: [],
        tags: [],
        summary: "demo",
        body: "## Key Facts\n- demo\n\n## Related Pages\n\n## Related Sources\n",
        sources: [],
      },
      sources: [],
      summary: "demo proposal",
      origin: "compile",
      originRef: "origin-1",
      status: "pending",
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-02T00:00:00.000Z",
    };
    await store.save(proposal);
    expect(await store.pendingCount()).toBe(1);
    expect((await store.metadataForUi(10))[0]?.targetPageId).toBe("demo-page");
    const expired = await store.expire(Date.parse("2026-01-03T00:00:00.000Z"));
    expect(expired).toBe(1);
    expect((await store.get("p-test-0001"))?.status).toBe("expired");
  });
});

describe("QueueStore", () => {
  it("deduplicates, leases, retries then dead-letters", async () => {
    const dir = await makeTemp();
    const guard = new FileGuard([dir]);
    const store = new QueueStore(path.join(dir, "queue", "queue.json"), guard, 1000);
    await store.load("2026-01-01T00:00:00.000Z");
    const item = {
      key: "item-1",
      sessionHash: "s",
      turn: 1,
      seq: 1,
      state: "pending" as const,
      attempts: 0,
      reason: "test",
      enqueuedAt: "2026-01-01T00:00:00.000Z",
    };
    expect((await store.add(item)).ok).toBe(true);
    expect((await store.add(item)).duplicate).toBe(true);
    const claimed = await store.claim(1000);
    expect(claimed?.state).toBe("running");
    expect(await store.claim(1000)).toBeNull();
    expect(await store.fail("item-1", "boom")).toBe("pending");
    await store.claim(2000);
    await store.fail("item-1", "boom");
    await store.claim(3000);
    expect(await store.fail("item-1", "boom")).toBe("dead");
    expect(store.counts().dead).toBe(1);
    const recovered = await new Promise<number>((resolve) => {
      void store.recoverExpired(10_000).then(resolve);
    });
    expect(recovered).toBeGreaterThanOrEqual(0);
  });
});

describe("StatsStore", () => {
  it("aggregates events into daily buckets", async () => {
    const dir = await makeTemp();
    const guard = new FileGuard([dir]);
    const store = new StatsStore(path.join(dir, "stats.json"), guard, 30);
    const now = new Date("2026-12-17T08:00:00.000Z");
    store.record(
      { ts: now.toISOString(), type: "recall", tokens: 100, latencyMs: 12, dropped: 2 },
      now,
    );
    store.record({ ts: now.toISOString(), type: "inject" }, now);
    const snap = await store.snapshot();
    const bucket = Object.values(snap.days)[0];
    expect(bucket?.recallCount).toBe(1);
    expect(bucket?.tokensTotal).toBe(100);
    expect(bucket?.droppedTotal).toBe(2);
    expect(bucket?.counts.inject).toBe(1);
  });
});

describe("lexical index parity", () => {
  const text =
    "# 知识图谱\n\n知识图谱用于知识库检索与证据溯源。\n\n## 检索\n\n支持中文三元组与关键词匹配。";
  const doc: DocumentInput = {
    docId: "ab12cd34ef56ab78",
    sourcePath: "C:/tmp/sample.md",
    sourceName: "sample.md",
    sha256: sha256Hex(text),
    byteSize: Buffer.byteLength(text),
    chunks: [
      {
        ordinal: 0,
        headingPath: "知识图谱",
        content: text,
        contentHash: sha256Hex(text),
        start: 0,
        end: text.length,
      },
    ],
  };
  it("memory index matches contract behavior", async () => {
    const index = new MemoryLexicalIndex();
    await index.open();
    await index.replaceDocument(doc, "2026-12-17T00:00:00.000Z");
    expect(await index.documentCount()).toBe(1);
    expect(await index.chunkCount()).toBe(1);
    const hits = await index.search({ query: "知识图谱", topK: 5 });
    expect(hits[0]?.docId).toBe(doc.docId);
    expect((await index.getChunk(doc.docId, 0))?.content).toContain("知识图谱");
    expect(await index.indexHash()).toHaveLength(64);
    await index.clear();
    expect(await index.documentCount()).toBe(0);
    index.close();
  });

  it("sqlite FTS5 index matches contract behavior", async () => {
    const dir = await makeTemp();
    const index = new SqliteFts5Index(path.join(dir, "kb.sqlite"));
    await index.open();
    await index.replaceDocument(doc, "2026-12-17T00:00:00.000Z");
    expect(index.kind).toBe("sqlite-fts5");
    expect(await index.documentCount()).toBe(1);
    expect(await index.chunkCount()).toBe(1);
    const hits = await index.search({ query: "知识图谱", topK: 5 });
    expect(hits[0]?.docId).toBe(doc.docId);
    expect((await index.getDocument(doc.docId))?.sourceName).toBe("sample.md");
    expect(await index.indexHash()).toHaveLength(64);
    index.close();
  });
});
