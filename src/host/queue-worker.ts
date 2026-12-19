/**
 * 捕获队列 worker（FR-09/24、REL-02）：事件入队后由独立 worker 处理，不由 session/event 阻塞执行。
 * 职责：notify 触发批量 drain；jobs 可用时挂到受控后台任务（owner=session），否则微任务 + fallback 定时器轮询；提供过期租约恢复与清理。
 * 边界：只调用 CaptureQueue.drain/recoverExpired 与 JobsAdapter.startTask；不读写 Vault 页面；不直接提交提案。
 * 失败模式：drain 异常记日志并停留在可重试状态；stop 等待在途任务结束，定时器 unref 不阻止进程退出。
 * 质量属性：FR-09/10/24、REL-02、REL-05、PERF-03。
 */
import type { CaptureQueue } from "../engines/capture-queue";
import type { QueueStore } from "../stores/queue-store";
import type { HostLogger } from "./ctx-get";
import type { JobsAdapter } from "./jobs-adapter";

export interface QueueWorkerDeps {
  queue: CaptureQueue;
  queueStore?: QueueStore;
  now: () => Date;
  logger?: HostLogger;
  jobs?: Pick<JobsAdapter, "available" | "startTask">;
  /** fallback 轮询间隔（毫秒），默认 1000。 */
  pollIntervalMs?: number;
  batchSize?: number;
}

export interface QueueWorker {
  /** 事件入队后调用：O(1) 标记，微任务内触发 drain 或提交受控任务。 */
  notify(owner?: string): void;
  /** 恢复过期租约（turn/end interrupted 时调用）。 */
  recover(nowMs?: number): Promise<number>;
  /** 卸载时停止定时器并等待在途 drain。 */
  stop(): Promise<void>;
}

const DEFAULT_POLL_MS = 1000;
const DEFAULT_BATCH = 5;

export function startQueueWorker(deps: QueueWorkerDeps): QueueWorker {
  const pollMs = Math.max(10, deps.pollIntervalMs ?? DEFAULT_POLL_MS);
  const batchSize = Math.max(1, deps.batchSize ?? DEFAULT_BATCH);
  let stopped = false;
  let inFlight: Promise<void> | null = null;
  let pending = false;
  let pendingOwner: string | undefined;
  let timer: ReturnType<typeof setInterval> | null = null;

  const logError = (label: string, err: unknown): void => {
    deps.logger?.warn?.(
      `anic-wiki: 捕获队列 worker ${label} 失败：${err instanceof Error ? err.message : String(err)}`,
    );
  };

  const scheduleIfPending = (): void => {
    if (stopped || !pending || inFlight) return;
    queueMicrotask(() => {
      void run();
    });
  };

  const finish = (): void => {
    inFlight = null;
    scheduleIfPending();
  };

  const runDirect = async (): Promise<void> => {
    await deps.queue.drain(batchSize);
  };

  const run = async (): Promise<void> => {
    if (stopped || inFlight) return;
    pending = false;
    const owner = pendingOwner;
    pendingOwner = undefined;
    if (deps.jobs?.available) {
      const started = deps.jobs.startTask({
        kind: "anic-wiki-capture",
        label: "anic-wiki capture queue drain",
        ...(owner ? { owner } : {}),
        task: async (job) => {
          job.progress("capture drain");
          const n = await deps.queue.drain(batchSize);
          if (n > 0) job.append(`processed=${n}\n`);
          return { processed: n };
        },
      });
      if (started.ok) {
        inFlight = started.done
          .then(
            () => undefined,
            () => undefined,
          )
          .finally(finish);
        return;
      }
      // jobs 启动失败：回退本地 drain，保证不丢条目
    }
    inFlight = runDirect()
      .catch((err) => logError("drain", err))
      .finally(finish);
  };

  const timerTick = async (): Promise<void> => {
    if (stopped || inFlight) return;
    const task = (async () => {
      try {
        await deps.queueStore?.recoverExpired(deps.now().getTime());
        await deps.queue.drain(batchSize);
      } catch (err) {
        logError("poll", err);
      }
    })();
    inFlight = task.finally(finish);
    await inFlight;
  };

  timer = setInterval(() => {
    void timerTick();
  }, pollMs);
  timer.unref?.();

  return {
    notify(owner?: string): void {
      if (stopped) return;
      pending = true;
      if (owner) pendingOwner = owner;
      if (inFlight) return;
      queueMicrotask(() => {
        void run();
      });
    },
    async recover(nowMs?: number): Promise<number> {
      if (!deps.queueStore) return 0;
      return deps.queueStore.recoverExpired(nowMs ?? deps.now().getTime());
    },
    async stop(): Promise<void> {
      if (stopped) {
        if (inFlight) await inFlight.catch(() => undefined);
        return;
      }
      stopped = true;
      pending = false;
      pendingOwner = undefined;
      if (timer) clearInterval(timer);
      timer = null;
      if (inFlight) await inFlight.catch(() => undefined);
    },
  };
}
