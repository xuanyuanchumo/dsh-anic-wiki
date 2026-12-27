/**
 * 第八轮观测存储回归：StatsStore 对非有限/负计数归一（不污染内存与落盘），
 * LocalJsonlSink 按事件时间的本地日期分桶，非法 ts 不得影响文件名/目录边界。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { StatsStore } from "../../src/stores/stats-store";
import { LocalJsonlSink } from "../../src/adapters/local-jsonl-sink";
import { FileGuard } from "../../src/stores/file-guard";
import { localDateKey } from "../../src/core/temporal";

const temps: string[] = [];
async function temp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-r8-obs-"));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of temps.splice(0))
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
});

describe("StatsStore record sanitization (round 8)", () => {
  it("ignores non-finite and negative token/latency/dropped values in memory and on disk", async () => {
    const dir = await temp();
    const guard = new FileGuard([dir]);
    const file = path.join(dir, "stats.json");
    const store = new StatsStore(file, guard, 30);
    const now = new Date("2026-12-26T08:00:00.000Z");
    store.record(
      { ts: now.toISOString(), type: "recall", tokens: 25, latencyMs: 7, dropped: 2 },
      now,
    );
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -50]) {
      store.record(
        { ts: now.toISOString(), type: "recall", tokens: bad, latencyMs: bad, dropped: bad },
        now,
      );
    }
    const snap = await store.snapshot();
    const bucket = snap.days[localDateKey(now)]!;
    expect(bucket.recallCount).toBe(5);
    expect(bucket.tokensTotal).toBe(25);
    expect(bucket.latencyMsTotal).toBe(7);
    expect(bucket.droppedTotal).toBe(2);
    await store.flush();
    const persisted = JSON.parse(await fs.readFile(file, "utf8")) as {
      days: Record<string, Record<string, unknown>>;
    };
    expect(persisted.days[localDateKey(now)]?.tokensTotal).toBe(25);
    expect(persisted.days[localDateKey(now)]?.latencyMsTotal).toBe(7);
    expect(persisted.days[localDateKey(now)]?.droppedTotal).toBe(2);
  });
});

describe("LocalJsonlSink local-day bucketing (round 8)", () => {
  it("buckets by the event timestamp's local calendar date, matching StatsStore", async () => {
    const dir = await temp();
    const guard = new FileGuard([dir]);
    const obsDir = path.join(dir, "observability");
    const sink = new LocalJsonlSink(obsDir, guard);
    // 17:30Z 在 UTC+8 已是次日；本地日期口径必须与 stats.json 的本地日桶一致。
    const ts = "2026-12-19T17:30:00.000Z";
    const expectedDay = localDateKey(new Date(ts));
    sink.emit({ ts, type: "inject", traceId: "t-local" });
    await sink.flush();
    const files = await fs.readdir(obsDir);
    expect(files).toEqual([`events-${expectedDay}.jsonl`]);
    const rows = (await fs.readFile(path.join(obsDir, `events-${expectedDay}.jsonl`), "utf8"))
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l) as { type: string; traceId: string });
    expect(rows).toEqual([{ ts, type: "inject", traceId: "t-local" }]);
  });

  it("never uses attacker-controlled ts text in the file name", async () => {
    const dir = await temp();
    const guard = new FileGuard([dir]);
    const obsDir = path.join(dir, "observability");
    const sink = new LocalJsonlSink(obsDir, guard);
    sink.emit({ ts: "../../escape", type: "inject", traceId: "bad" });
    sink.emit({ ts: "2026-12-26T08:00:00.000Z", type: "inject", traceId: "good" });
    await sink.flush();
    const files = await fs.readdir(obsDir);
    expect(files.every((f) => /^events-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f))).toBe(true);
    expect(await fs.readdir(path.join(dir, "escape")).catch(() => [])).toEqual([]);
    expect(files).toContain(`events-${localDateKey(new Date("2026-12-26T08:00:00.000Z"))}.jsonl`);
  });
});
