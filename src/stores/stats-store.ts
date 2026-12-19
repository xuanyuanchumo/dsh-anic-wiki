/**
 * 观测统计存储：按日桶聚合事件计数、召回 token/latency、错误与丢弃（stats.json，≤256 KiB）。
 * 职责：与 events-*.jsonl 双通道；仅存计数/哈希/枚举，无正文；保留 retentionDays。
 * 边界：只写 observability/stats.json；失败静默，不影响主流程。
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
        const parsed = JSON.parse(text) as StatsData;
        if (parsed && parsed.version === 1 && parsed.days && typeof parsed.days === "object") {
          this.data = parsed;
          return parsed;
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
    const cutoff = new Date(now.getTime() - this.retention() * 86_400_000)
      .toISOString()
      .slice(0, 10);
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
