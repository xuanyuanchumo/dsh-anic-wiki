/**
 * 向量缓存持久化测试：Float32 编解码、模型隔离、容量裁剪、损坏备份重建与关闭后安全降级。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  SqliteVectorCache,
  decodeVector,
  encodeVector,
} from "../../src/adapters/vector-cache-sqlite";

const temps: string[] = [];
const caches: SqliteVectorCache[] = [];
async function tempFile(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-vc-"));
  temps.push(dir);
  return path.join(dir, "derived", "vectors.sqlite");
}

afterEach(async () => {
  for (const cache of caches.splice(0)) cache.close();
  for (const dir of temps.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

describe("SqliteVectorCache", () => {
  it("round-trips Float32 vectors with model isolation and persistence", async () => {
    const file = await tempFile();
    const first = new SqliteVectorCache(file);
    caches.push(first);
    await first.open();
    await first.put("m1", "hash-a", [0.5, -1.25, 2], "2026-12-21T00:00:00.000Z");
    await first.put("m2", "hash-a", [3, 4, 5], "2026-12-21T00:00:01.000Z");
    expect(await first.get("m1", "hash-a")).toEqual([0.5, -1.25, 2]);
    expect(await first.get("m2", "hash-a")).toEqual([3, 4, 5]);
    await first.put("m1", "bad", [1, Number.NaN], "2026-12-21T00:00:02.000Z");
    expect(await first.get("m1", "bad")).toBeUndefined();
    expect(await first.stats()).toEqual({ entries: 2, bytes: 24, models: 2 });
    first.close();

    const reopened = new SqliteVectorCache(file);
    caches.push(reopened);
    await reopened.open();
    expect(await reopened.get("m1", "hash-a")).toEqual([0.5, -1.25, 2]);
    await reopened.invalidateModel("m1");
    expect(await reopened.get("m1", "hash-a")).toBeUndefined();
    expect(await reopened.get("m2", "hash-a")).toEqual([3, 4, 5]);
  });

  it("trims oldest entries when capacity is exceeded", async () => {
    const file = await tempFile();
    const cache = new SqliteVectorCache(file, { maxEntries: 2, maxBytes: 1024 });
    caches.push(cache);
    await cache.open();
    await cache.put("m", "a", [1, 0], "2026-12-21T00:00:00.000Z");
    await cache.put("m", "b", [0, 1], "2026-12-21T00:00:01.000Z");
    await cache.put("m", "c", [1, 1], "2026-12-21T00:00:02.000Z");
    expect(await cache.get("m", "a")).toBeUndefined();
    expect(await cache.get("m", "b")).toEqual([0, 1]);
    expect(await cache.get("m", "c")).toEqual([1, 1]);
    expect((await cache.stats()).entries).toBe(2);
  });

  it("converges byte capacity in one trim even with variable-sized vectors", async () => {
    const file = await tempFile();
    const cache = new SqliteVectorCache(file, { maxEntries: 100, maxBytes: 100 });
    caches.push(cache);
    await cache.open();
    for (let i = 0; i < 17; i += 1) {
      await cache.put(
        "m",
        `small-${i}`,
        [i],
        `2026-12-21T00:00:${String(i).padStart(2, "0")}.000Z`,
      );
    }
    await cache.put(
      "m",
      "large",
      Array.from({ length: 20 }, () => 1),
      "2026-12-21T00:01:00.000Z",
    );
    const stats = await cache.stats();
    expect(stats.bytes).toBeLessThanOrEqual(100);
    expect(await cache.get("m", "large")).toEqual(Array.from({ length: 20 }, () => 1));
    expect(await cache.get("m", "small-0")).toBeUndefined();
    expect(await cache.get("m", "small-16")).not.toBeUndefined();
  });

  it("backs up a corrupt file and rebuilds an empty cache", async () => {
    const file = await tempFile();
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "not a sqlite database", "utf8");
    const cache = new SqliteVectorCache(file);
    caches.push(cache);
    await cache.open();
    expect(await cache.get("m", "x")).toBeUndefined();
    await cache.put("m", "x", [1], "2026-12-21T00:00:00.000Z");
    expect(await cache.get("m", "x")).toEqual([1]);
    const files = await fs.readdir(path.dirname(file));
    expect(files.some((f) => f.startsWith("vectors.sqlite.corrupt-"))).toBe(true);
  });

  it("validates encoded blobs and degrades safely after close", async () => {
    expect(decodeVector(encodeVector([1, 2]), 3)).toBeUndefined();
    expect(decodeVector(new Uint8Array([1, 2]), 0)).toBeUndefined();
    const cache = new SqliteVectorCache(":memory:");
    caches.push(cache);
    await cache.put("m", "x", [1], "t");
    expect(await cache.get("m", "x")).toBeUndefined();
    cache.close();
    expect(await cache.get("m", "x")).toBeUndefined();
    expect(await cache.stats()).toEqual({ entries: 0, bytes: 0, models: 0 });
  });
});
