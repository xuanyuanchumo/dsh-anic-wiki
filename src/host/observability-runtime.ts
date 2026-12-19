/**
 * 观测运行期控制器：按 volatile 配置实时启停 JSONL 与统计通道（OBS-04、FR-22）。
 * 职责：启用时懒建 LocalJsonlSink/StatsStore；关闭时停止写入、刷盘并清理 observability 目录；
 *   启停竞态时把清理完成前的新事件有界排队（≤256），清理完成后自动激活并回放。
 * 边界：仅操作 observabilityDir；失败静默；不持有业务状态；dispose 后不再激活或写入。
 * 失败模式：IO 错误吞掉；关闭清理异步串行化。
 * 质量属性：OBS-01/02/04/05/06、SEC-03、MNT-02。
 */
import type { ActivityEvent } from "../contracts/events";
import { LocalJsonlSink, NullSink, type ActivitySinkPort } from "../adapters/local-jsonl-sink";
import { StatsStore } from "../stores/stats-store";
import type { FileGuard } from "../stores/file-guard";

const PENDING_EVENT_MAX = 256;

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
  let cleaning = false;
  let pendingEnable = false;
  let disposed = false;
  let queued: ActivityEvent[] = [];
  let cleanupChain: Promise<void> = Promise.resolve();

  const activate = (): void => {
    active = true;
    pendingEnable = false;
    sink = new LocalJsonlSink(opts.dir, opts.guard);
    stats = new StatsStore(StatsStore.file(opts.dir), opts.guard, opts.retentionDays);
  };

  const deliver = (event: ActivityEvent): void => {
    try {
      sink.emit(event);
      stats?.record(event, opts.now());
    } catch {
      /* 观测失败不影响主流程 */
    }
  };

  const drainQueued = (): void => {
    const events = queued.splice(0);
    for (const event of events) deliver(event);
  };

  const scheduleCleanup = (
    oldSink: ActivitySinkPort | null,
    oldStats: StatsStore | null,
  ): Promise<void> => {
    if (cleaning) return cleanupChain;
    cleaning = true;
    cleanupChain = cleanupChain
      .then(async () => {
        await oldSink?.flush().catch(() => undefined);
        await oldStats?.flush().catch(() => undefined);
        await opts.guard.removeDir(opts.dir).catch(() => undefined);
      })
      .catch(() => undefined)
      .then(() => {
        cleaning = false;
        if (!disposed && pendingEnable && opts.enabled()) {
          activate();
          drainQueued();
        } else if (disposed || !opts.enabled()) {
          pendingEnable = false;
          queued = [];
        }
      });
    return cleanupChain;
  };

  const disable = (): void => {
    pendingEnable = false;
    queued = [];
    if (!active) return;
    active = false;
    const oldSink = sink;
    const oldStats = stats;
    sink = new NullSink();
    stats = null;
    void scheduleCleanup(oldSink, oldStats);
  };

  const ensureEnabled = (): void => {
    if (active || cleaning) return;
    activate();
  };

  let ready: Promise<void>;
  if (opts.enabled()) {
    ensureEnabled();
    ready = Promise.resolve();
  } else {
    ready = scheduleCleanup(null, null);
  }

  return {
    ready,
    emit(event: ActivityEvent): void {
      if (disposed) return;
      if (!opts.enabled()) {
        disable();
        return;
      }
      if (cleaning) {
        pendingEnable = true;
        if (queued.length < PENDING_EVENT_MAX) queued.push(event);
        return;
      }
      ensureEnabled();
      deliver(event);
    },
    async flush(): Promise<void> {
      await cleanupChain;
      await sink.flush().catch(() => undefined);
      await stats?.flush().catch(() => undefined);
      await cleanupChain;
    },
    async dispose(): Promise<void> {
      disposed = true;
      pendingEnable = false;
      queued = [];
      if (active) {
        active = false;
        const oldSink = sink;
        const oldStats = stats;
        sink = new NullSink();
        stats = null;
        void scheduleCleanup(oldSink, oldStats);
      }
      await cleanupChain;
    },
  };
}
