/**
 * 内置向量 lane 装配单测：索引分块枚举/上限/容错、本地哈希 lane 排序、噪声门限与 modelKey 隔离。
 */
import { describe, expect, it } from "vite-plus/test";
import type { LexicalIndex } from "../../src/contracts/ports";
import {
  createIndexChunkSource,
  createLocalHashVectorLane,
  LOCAL_HASH_MIN_SCORE,
} from "../../src/host/vector-lane-runtime";
import { LOCAL_HASH_EMBED_MODEL } from "../../src/adapters/local-hash-embedding";

interface FakeDoc {
  docId: string;
  chunks: Array<{ chunkId: number; content: string }>;
}

function fakeIndex(docs: FakeDoc[]): LexicalIndex {
  return {
    listDocuments: async () => docs.map((d) => ({ docId: d.docId })),
    listChunks: async (docId: string) => docs.find((d) => d.docId === docId)?.chunks ?? [],
  } as unknown as LexicalIndex;
}

describe("vector lane runtime", () => {
  it("enumerates chunks lazily, respects maxChunks and fails soft", async () => {
    const index = fakeIndex([
      {
        docId: "doc-a",
        chunks: [
          { chunkId: 0, content: "证据检索 alpha" },
          { chunkId: 1, content: "unrelated text" },
        ],
      },
      { docId: "doc-b", chunks: [{ chunkId: 0, content: "证据检索 beta" }] },
    ]);
    const limited = createIndexChunkSource({ getIndex: () => index, maxChunks: 2 });
    expect((await limited.listChunks()).map((c) => `${c.docId}#${c.chunkId}`)).toEqual([
      "doc-a#0",
      "doc-a#1",
    ]);
    expect(await createIndexChunkSource({ getIndex: () => undefined }).listChunks()).toEqual([]);
    const broken = {
      listDocuments: async () => {
        throw new Error("index offline");
      },
    } as unknown as LexicalIndex;
    expect(await createIndexChunkSource({ getIndex: () => broken }).listChunks()).toEqual([]);
  });

  it("ranks matching chunks, drops noise below floor, and is stable across calls", async () => {
    const index = fakeIndex([
      {
        docId: "doc-a",
        chunks: [{ chunkId: 0, content: "证据检索与召回预算：按 token 预算装配 evidence recall" }],
      },
      { docId: "doc-b", chunks: [{ chunkId: 0, content: "今天天气晴朗适合散步 sunny weather" }] },
    ]);
    const lane = createLocalHashVectorLane({
      getIndex: () => index,
      now: () => new Date("2026-12-27T00:00:00.000Z"),
    });
    expect(lane.kind).toBe("embedding");
    const hits = await lane.search("证据检索 召回预算", 5);
    expect(hits[0]).toMatchObject({ docId: "doc-a", chunkId: 0 });
    expect(hits[0]?.score).toBeGreaterThanOrEqual(LOCAL_HASH_MIN_SCORE);
    expect(hits.some((h) => h.docId === "doc-b")).toBe(false);
    expect(await lane.search("证据检索 召回预算", 5)).toEqual(hits);
    expect(await lane.search("   ", 5)).toEqual([]);
    const strict = createLocalHashVectorLane({
      getIndex: () => index,
      minScore: 0.999,
    });
    expect(await strict.search("证据检索 召回预算", 5)).toEqual([]);
    expect(LOCAL_HASH_EMBED_MODEL).toBe("local-hash-v1-256");
  });
});
