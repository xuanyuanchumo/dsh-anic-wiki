/**
 * Q6 CJK 短查询（1–2 字）双索引金标测试（FR-02、UP-02）。
 * 职责：加载 fixtures/queries/zh-short.json，验证 SQLite LIKE 回退与内存索引 Top5 排名一致。
 * 边界：仅使用公开 LexicalIndex 契约，不 mock 核心检索逻辑。
 * 质量属性：UP-02、REL-04。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { readFileSync, promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { MemoryLexicalIndex } from "../../src/adapters/memory-lexical-index";
import { SqliteFts5Index } from "../../src/adapters/sqlite-fts5-index";
import type { DocumentInput, LexicalIndex } from "../../src/contracts/ports";
import { sha256Hex } from "../../src/core/hash";

interface FixtureChunk {
  ordinal: number;
  headingPath: string;
  content: string;
}
interface FixtureDocument {
  docId: string;
  sourceName: string;
  sourcePath: string;
  chunks: FixtureChunk[];
}
interface FixtureQuery {
  id: string;
  query: string;
  expectedTop: string;
}
interface ShortQueryFixture {
  version: number;
  documents: FixtureDocument[];
  queries: FixtureQuery[];
}

const FIXTURE_PATH = path.resolve(process.cwd(), "fixtures/queries/zh-short.json");
const fixture = JSON.parse(readFileSync(FIXTURE_PATH, "utf8")) as ShortQueryFixture;
const tmpDirs: string[] = [];

afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

function toDocumentInput(doc: FixtureDocument): DocumentInput {
  return {
    docId: doc.docId,
    sourcePath: doc.sourcePath,
    sourceName: doc.sourceName,
    sha256: sha256Hex(doc.docId),
    byteSize: doc.chunks.reduce((sum, c) => sum + c.content.length + c.headingPath.length, 0),
    chunks: doc.chunks.map((c) => ({
      ordinal: c.ordinal,
      headingPath: c.headingPath,
      content: c.content,
      contentHash: sha256Hex(c.content),
      start: c.ordinal * 400,
      end: c.ordinal * 400 + c.content.length,
    })),
  };
}

async function seed(index: LexicalIndex): Promise<void> {
  for (const doc of fixture.documents) {
    await index.replaceDocument(toDocumentInput(doc), "2026-12-18T00:00:00.000Z");
  }
}

describe("CJK short-query golden fixture", () => {
  it("declares 20 queries of 1–2 Chinese characters with resolvable expected hits", () => {
    expect(fixture.version).toBe(1);
    expect(fixture.queries).toHaveLength(20);
    const known = new Set<string>();
    for (const doc of fixture.documents) {
      for (const chunk of doc.chunks) known.add(`${doc.docId}#${chunk.ordinal}`);
    }
    for (const q of fixture.queries) {
      const chars = Array.from(q.query);
      expect(chars.length).toBeGreaterThanOrEqual(1);
      expect(chars.length).toBeLessThanOrEqual(2);
      expect(q.query).toMatch(/^[\u3400-\u9fff]+$/u);
      expect(known.has(q.expectedTop)).toBe(true);
    }
  });

  it("SQLite LIKE fallback and memory index return identical Top5 rankings for short queries", async () => {
    const memory = new MemoryLexicalIndex();
    await memory.open();
    await seed(memory);

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-short-"));
    tmpDirs.push(dir);
    const sqlite = new SqliteFts5Index(path.join(dir, "kb.sqlite"));
    await sqlite.open();
    await seed(sqlite);
    try {
      for (const q of fixture.queries) {
        const memHits = await memory.search({ query: q.query, topK: 5 });
        const sqlHits = await sqlite.search({ query: q.query, topK: 5 });
        const memIds = memHits.map((h) => `${h.docId}#${h.chunkId}`);
        const sqlIds = sqlHits.map((h) => `${h.docId}#${h.chunkId}`);
        expect(memIds, `${q.id} ${q.query} memory vs sqlite`).toEqual(sqlIds);
        expect(sqlIds[0], `${q.id} ${q.query} expected top`).toBe(q.expectedTop);
      }
    } finally {
      memory.close();
      sqlite.close();
    }
  });

  it("returns no hits for non-positive or non-finite topK in both FTS and LIKE paths", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-topk-"));
    tmpDirs.push(dir);
    const sqlite = new SqliteFts5Index(path.join(dir, "kb.sqlite"));
    await sqlite.open();
    await seed(sqlite);
    try {
      const shortQuery = fixture.queries[0]!;
      for (const topK of [0, -1, -50, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(await sqlite.search({ query: shortQuery.query, topK })).toEqual([]);
        expect(await sqlite.search({ query: "compile", topK })).toEqual([]);
      }
      const hit = await sqlite.search({ query: shortQuery.query, topK: 1 });
      expect(hit).toHaveLength(1);
      expect(`${hit[0]!.docId}#${hit[0]!.chunkId}`).toBe(shortQuery.expectedTop);
    } finally {
      sqlite.close();
    }
  });

  it("returns no hits for non-positive or non-finite topK in the memory index too", async () => {
    const memory = new MemoryLexicalIndex();
    await memory.open();
    await seed(memory);
    try {
      const shortQuery = fixture.queries[0]!;
      for (const topK of [0, -1, -50, Number.NaN, Number.POSITIVE_INFINITY]) {
        expect(await memory.search({ query: shortQuery.query, topK })).toEqual([]);
        expect(await memory.search({ query: "compile", topK })).toEqual([]);
      }
      const hit = await memory.search({ query: shortQuery.query, topK: 1 });
      expect(hit).toHaveLength(1);
      expect(`${hit[0]!.docId}#${hit[0]!.chunkId}`).toBe(shortQuery.expectedTop);
    } finally {
      memory.close();
    }
  });

  it("caps memory index topK at 100 (inverted path) and 50 (LIKE fallback) like SQLite", async () => {
    const memory = new MemoryLexicalIndex();
    await memory.open();
    const chunks = Array.from({ length: 130 }, (_, ordinal) => {
      const content = `alpha 锁 记录 ${ordinal}`;
      return {
        ordinal,
        headingPath: "# alpha",
        content,
        contentHash: sha256Hex(content),
        start: ordinal * 32,
        end: ordinal * 32 + content.length,
      };
    });
    await memory.replaceDocument(
      {
        docId: "cap-doc",
        sourcePath: "fixtures/queries/cap.md",
        sourceName: "cap.md",
        sha256: sha256Hex("cap-doc"),
        byteSize: 130 * 32,
        chunks,
      },
      "2026-12-18T00:00:00.000Z",
    );
    try {
      expect(await memory.search({ query: "alpha", topK: 1000 })).toHaveLength(100);
      expect(await memory.search({ query: "锁", topK: 1000 })).toHaveLength(50);
    } finally {
      memory.close();
    }
  });

  it("memory index matches 1-character CJK queries after deletion/replace", async () => {
    const memory = new MemoryLexicalIndex();
    await memory.open();
    await seed(memory);
    expect((await memory.search({ query: "锁", topK: 5 }))[0]?.docId).toBe("zh-compile");
    const replaced: DocumentInput = {
      docId: "zh-temp",
      sourcePath: "fixtures/queries/zh-temp.md",
      sourceName: "zh-temp.md",
      sha256: sha256Hex("zh-temp"),
      byteSize: 16,
      chunks: [
        {
          ordinal: 0,
          headingPath: "# 锁",
          content: "唯一 的 锁 记录",
          contentHash: sha256Hex("唯一 的 锁 记录"),
          start: 0,
          end: 8,
        },
      ],
    };
    await memory.replaceDocument(replaced, "2026-12-18T00:00:00.000Z");
    expect((await memory.search({ query: "锁", topK: 5 }))[0]?.docId).toBe("zh-temp");
    await memory.replaceDocument({ ...replaced, chunks: [] }, "2026-12-18T00:00:00.000Z");
    expect((await memory.search({ query: "锁", topK: 5 }))[0]?.docId).toBe("zh-compile");
    expect(await memory.search({ query: "锁", topK: 0 })).toEqual([]);
    memory.close();
  });

  it("SQLite LIKE fallback ranks high-scoring matches beyond the first 2000 matching rows", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-short-big-"));
    tmpDirs.push(dir);
    const sqlite = new SqliteFts5Index(path.join(dir, "kb.sqlite"));
    await sqlite.open();
    const total = 2005;
    const chunks = Array.from({ length: total }, (_, ordinal) => {
      const isTarget = ordinal === total - 1;
      const content = isTarget ? "键 键 键 命中" : `关键词 记录 条目 ${ordinal}`;
      return {
        ordinal,
        headingPath: isTarget ? "# 目标 / 键" : "# 普通 记录",
        content,
        contentHash: sha256Hex(content),
        start: ordinal * 64,
        end: ordinal * 64 + content.length,
      };
    });
    await sqlite.replaceDocument(
      {
        docId: "zh-big",
        sourcePath: "fixtures/queries/zh-big.md",
        sourceName: "zh-big.md",
        sha256: sha256Hex("zh-big"),
        byteSize: total * 64,
        chunks,
      },
      "2026-12-18T00:00:00.000Z",
    );
    try {
      const hits = await sqlite.search({ query: "键", topK: 5 });
      expect(`${hits[0]?.docId}#${hits[0]?.chunkId}`).toBe("zh-big#2004");
    } finally {
      sqlite.close();
    }
  });
});
