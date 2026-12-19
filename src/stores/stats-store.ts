/**
 * 观测统计存储：按日桶聚合事件计数、召回 token/latency、错误与丢弃（stats.json，≤256 KiB）。
 * 职责：与 events-*.jsonl 双通道；仅存计数/哈希/枚举，无正文；保留 retentionDays（本地日期）。
 * 边界：只写 observability/stats.json；失败静默，不影响主流程；加载时逐桶校验/规范化。
 * 失败模式：损坏文件重建；超限裁剪最旧日桶；IO 失败吞掉。
 * 质量属性：OBS-01/03/04/05/06、SEC-03。
 */
import path from "node:path";
import type { ActivityEvent } from "../contracts/events";
import { OBS_RETENTION_DAYS } from "../contracts/constants";
import { localDateKey } from "../core/temporal";
import type { FileGuard } from "./file-guard";

export const STATS_MAX_BYTES = 256 * 1024;

export interface DayBucket {
  counts: Record<string, number>;
  recallCount: number;
  injectCount: number;
  tokensTotal: number;
  latencyMsTotal: number;
  droppedTotal: number;
  errorCount: number;
}

export interface StatsData {
  version: 1;
  days: Record<string, DayBucket>;
}

function emptyBucket(): DayBucket {
  return {
    counts: {},
    recallCount: 0,
    injectCount: 0,
    tokensTotal: 0,
    latencyMsTotal: 0,
    droppedTotal: 0,
    errorCount: 0,
  };
}

function finiteNonNeg(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : fallback;
}

function normalizeBucket(value: unknown): DayBucket | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const bucket = emptyBucket();
  if (raw.counts && typeof raw.counts === "object" && !Array.isArray(raw.counts)) {
    for (const [type, count] of Object.entries(raw.counts as Record<string, unknown>)) {
      if (typeof count === "number" && Number.isFinite(count) && count >= 0) {
        bucket.counts[type] = Math.floor(count);
      }
    }
  }
  bucket.recallCount = finiteNonNeg(raw.recallCount);
  bucket.injectCount = finiteNonNeg(raw.injectCount);
  bucket.tokensTotal = finiteNonNeg(raw.tokensTotal);
  bucket.latencyMsTotal = finiteNonNeg(raw.latencyMsTotal);
  bucket.droppedTotal = finiteNonNeg(raw.droppedTotal);
  bucket.errorCount = finiteNonNeg(raw.errorCount);
  return bucket;
}

function normalizeStats(parsed: unknown): StatsData | null {
  if (!parsed || typeof parsed !== "object") return null;
  const raw = parsed as Record<string, unknown>;
  if (raw.version !== 1 || !raw.days || typeof raw.days !== "object" || Array.isArray(raw.days)) {
    return null;
  }
  const days: Record<string, DayBucket> = {};
  for (const [key, value] of Object.entries(raw.days as Record<string, unknown>)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
    const bucket = normalizeBucket(value);
    if (bucket) days[key] = bucket;
  }
  return { version: 1, days };
}

export class StatsStore {
  private data: StatsData | null = null;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    readonly filePath: string,
    private readonly guard: FileGuard,
    private readonly retentionDays: number | (() => number) = OBS_RETENTION_DAYS,
  ) {}

  private retention(): number {
    const raw =
      typeof this.retentionDays === "function" ? this.retentionDays() : this.retentionDays;
    return Number.isFinite(raw) ? Math.max(1, Math.min(365, Math.floor(raw))) : OBS_RETENTION_DAYS;
  }

  private async load(): Promise<StatsData> {
    if (this.data) return this.data;
    const text = await this.guard.readTextIfExists(this.filePath);
    if (text !== undefined) {
      try {
        const normalized = normalizeStats(JSON.parse(text));
        if (normalized) {
          this.data = normalized;
          return normalized;
        }
      } catch {
        /* 损坏重建 */
      }
    }
    this.data = { version: 1, days: {} };
    return this.data;
  }

  private prune(data: StatsData, now: Date): void {
    const keys = Object.keys(data.days).sort();
    const cutoff = localDateKey(new Date(now.getTime() - this.retention() * 86_400_000));
    for (const key of keys) {
      if (key < cutoff) delete data.days[key];
    }
    const remaining = Object.keys(data.days).sort();
    while (
      remaining.length > 1 &&
      Buffer.byteLength(JSON.stringify(data), "utf8") > STATS_MAX_BYTES
    ) {
      const oldest = remaining.shift();
      if (oldest) delete data.days[oldest];
    }
  }

  record(event: ActivityEvent, now: Date = new Date()): void {
    this.chain = this.chain
      .then(async () => {
        const data = await this.load();
        const key = localDateKey(now);
        const bucket = (data.days[key] ??= emptyBucket());
        const type = String(event.type);
        bucket.counts[type] = (bucket.counts[type] ?? 0) + 1;
        if (type === "recall") {
          bucket.recallCount += 1;
          if (typeof event.tokens === "number") bucket.tokensTotal += event.tokens;
          if (typeof event.latencyMs === "number") bucket.latencyMsTotal += event.latencyMs;
          if (typeof event.dropped === "number") bucket.droppedTotal += event.dropped;
        }
        if (type === "inject") bucket.injectCount += 1;
        if (type === "error") bucket.errorCount += 1;
        this.prune(data, now);
        await this.guard.atomicWrite(this.filePath, `${JSON.stringify(data)}\n`, {
          maxBytes: STATS_MAX_BYTES,
        });
      })
      .catch(() => undefined);
  }

  async snapshot(): Promise<StatsData> {
    await this.chain;
    return structuredClone(await this.load());
  }

  async flush(): Promise<void> {
    await this.chain;
  }

  static file(directory: string): string {
    return path.join(directory, "stats.json");
  }
}
