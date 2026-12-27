/**
 * 本地观测 sink：按日 JSONL、脱敏、单条/每日字节上限、关闭时零持久化。
 * 职责：Observability 通道落盘；超限丢最旧并计数。
 * 边界：只写 `observability/` 下文件；不记录正文/路径/凭据；失败不影响主流程。
 * 失败模式：IO 失败静默降级（calls swallowed），flush 可等待队列。
 * 质量属性：OBS-01/02/03/04/05/06、SEC-03。
 */
import path from "node:path";
import type { ActivityEvent } from "../contracts/events";
import type { ActivitySink as SinkPort } from "../contracts/ports";
import { OBS_DAILY_MAX_BYTES, OBS_EVENT_MAX_BYTES } from "../contracts/constants";
import { redactObject } from "../core/redact";
import { truncateSafe } from "../core/sanitize";
import { localDateKey } from "../core/temporal";
import type { FileGuard } from "../stores/file-guard";

/** 事件所属本地日期桶：非法 ts 回退当前本地日期，绝不让任意文本进入文件名。 */
function eventLocalDay(ts: unknown): string {
  const date = typeof ts === "string" ? new Date(ts) : new Date(Number.NaN);
  return localDateKey(Number.isFinite(date.getTime()) ? date : new Date());
}

export class LocalJsonlSink implements SinkPort {
  private dropped = 0;
  private chain: Promise<void> = Promise.resolve();

  constructor(
    readonly dir: string,
    private readonly guard: FileGuard,
  ) {}

  emit(event: ActivityEvent): void {
    const safe = redactObject(event);
    let line = JSON.stringify(safe);
    if (Buffer.byteLength(line, "utf8") > OBS_EVENT_MAX_BYTES) {
      line = JSON.stringify({ ts: safe.ts, type: safe.type, truncated: true });
      if (Buffer.byteLength(line, "utf8") > OBS_EVENT_MAX_BYTES)
        line = truncateSafe(line, OBS_EVENT_MAX_BYTES, "");
    }
    const day = eventLocalDay(event.ts);
    const file = path.join(this.dir, `events-${day}.jsonl`);
    this.chain = this.chain.then(() => this.appendWithCap(file, line)).catch(() => undefined);
  }

  private async appendWithCap(file: string, line: string): Promise<void> {
    await this.guard.ensureDir(this.dir);
    const existing = (await this.guard.readTextIfExists(file)) ?? "";
    const lineBytes = Buffer.byteLength(line, "utf8") + 1;
    if (lineBytes > OBS_DAILY_MAX_BYTES) {
      this.dropped += 1;
      return;
    }
    const lines = existing.split("\n").filter(Boolean);
    let total = lines.reduce((sum, line) => sum + Buffer.byteLength(line, "utf8") + 1, 0);
    while (lines.length > 0 && total + lineBytes > OBS_DAILY_MAX_BYTES) {
      const removed = lines.shift();
      total -= Buffer.byteLength(removed ?? "", "utf8") + 1;
      this.dropped += 1;
    }
    lines.push(line);
    await this.guard.atomicWrite(file, `${lines.join("\n")}\n`, {
      maxBytes: OBS_DAILY_MAX_BYTES,
    });
  }

  flush(): Promise<void> {
    return this.chain;
  }

  async close(): Promise<void> {
    await this.flush();
  }

  droppedCount(): number {
    return this.dropped;
  }
}

export class NullSink implements SinkPort {
  emit(_event: ActivityEvent): void {
    // 丢弃事件（观测关闭时使用）
  }
  async flush(): Promise<void> {}
  async close(): Promise<void> {}
}

/** 合并多个 sink：任一失败不影响其他。 */
export class MultiSink implements SinkPort {
  constructor(private readonly sinks: SinkPort[]) {}

  emit(event: ActivityEvent): void {
    for (const sink of this.sinks) {
      try {
        sink.emit(event);
      } catch {
        // 观测失败不影响主流程
      }
    }
  }

  async flush(): Promise<void> {
    for (const sink of this.sinks) await sink.flush().catch(() => undefined);
  }

  async close(): Promise<void> {
    for (const sink of this.sinks) await sink.close().catch(() => undefined);
  }
}

export type { SinkPort as ActivitySinkPort };
