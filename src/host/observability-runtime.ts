/**
 * 观测运行期控制器：按 volatile 配置实时启停 JSONL 与统计通道（OBS-04、FR-22）。
 * 职责：启用时懒建 LocalJsonlSink/StatsStore；关闭时停止写入、刷盘并清理 observability 目录。
 * 边界：仅操作 observabilityDir；失败静默；不持有业务状态。
 * 失败模式：IO 错误吞掉；关闭清理异步串行化。
 * 质量属性：OBS-01/02/04/05/06、SEC-03、MNT-02。
 */
import { promises as fs } from "node:fs";
import type { ActivityEvent } from "../contracts/events";
import { LocalJsonlSink, NullSink, type ActivitySinkPort } from "../adapters/local-jsonl-sink";
import { StatsStore } from "../stores/stats-store";
import type { FileGuard } from "../stores/file-guard";

export interface ObservabilityRuntimeOptions {
  dir: string;
  guard: FileGuard;
  now: () => Date;
  enabled: () => boolean;
  retentionDays: () => number;
}

export interface ObservabilityRuntime {
  ready: Promise<void>;
  emit(event: ActivityEvent): void;
  flush(): Promise<void>;
  dispose(): Promise<void>;
}

export function createObservabilityRuntime(
  opts: ObservabilityRuntimeOptions,
): ObservabilityRuntime {
  let active = false;
  let sink: ActivitySinkPort = new NullSink();
  let stats: StatsStore | null = null;
  let cleanupChain: Promise<void> = Promise.resolve();

  const ensureEnabled = (): void => {
    if (active) return;
    active = true;
    sink = new LocalJsonlSink(opts.dir, opts.guard);
    stats = new StatsStore(StatsStore.file(opts.dir), opts.guard, opts.retentionDays);
  };

  const disable = (): void => {
    if (!active) return;
    active = false;
    const oldSink = sink;
    const oldStats = stats;
    sink = new NullSink();
    stats = null;
    cleanupChain = cleanupChain
      .then(async () => {
        await oldSink.flush().catch(() => undefined);
        await oldStats?.flush().catch(() => undefined);
        await fs.rm(opts.dir, { recursive: true, force: true }).catch(() => undefined);
      })
      .catch(() => undefined);
  };

  const ready = opts.enabled()
    ? Promise.resolve(ensureEnabled())
    : fs.rm(opts.dir, { recursive: true, force: true }).then(
        () => undefined,
        () => undefined,
      );

  return {
    ready,
    emit(event: ActivityEvent): void {
      if (!opts.enabled()) {
        disable();
        return;
      }
      ensureEnabled();
      try {
        sink.emit(event);
        stats?.record(event, opts.now());
      } catch {
        /* 观测失败不影响主流程 */
      }
    },
    async flush(): Promise<void> {
      await sink.flush().catch(() => undefined);
      await stats?.flush().catch(() => undefined);
      await cleanupChain;
    },
    async dispose(): Promise<void> {
      await sink.flush().catch(() => undefined);
      await stats?.flush().catch(() => undefined);
      await cleanupChain;
    },
  };
}
