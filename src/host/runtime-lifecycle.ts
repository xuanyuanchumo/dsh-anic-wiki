/**
 * 运行时生命周期协调：状态机、在途操作追踪、取消信号合并与幂等清理。
 * 职责：热重载/卸载时先进入 draining、合并宿主 exec.signal、等待在途操作收敛，再逆序释放宿主注册与打开资源。
 * 边界：不访问宿主服务、不注册事件；只管理本插件自有资源生命周期。
 * 失败模式：排空超时记录告警并继续释放；单个释放步骤失败不阻断其余步骤；重复/并发 dispose 返回同一 Promise。
 * 质量属性：FR-38、COMPAT-02、REL-05、MNT-02、PERF-05。
 */
import { DomainError } from "../contracts/errors";
import type { HostLogger } from "./ctx-get";

export const LIFECYCLE_DRAIN_TIMEOUT_MS = 5000;

export type LifecyclePhase = "active" | "draining" | "drained";

export interface LifecycleDrainResult {
  drained: boolean;
  remaining: number;
  timedOut: boolean;
}

export function isAbortSignal(value: unknown): value is AbortSignal {
  if (!value || typeof value !== "object") return false;
  const s = value as { aborted?: unknown; addEventListener?: unknown };
  return typeof s.aborted === "boolean" && typeof s.addEventListener === "function";
}

export function signalOf(exec: unknown): AbortSignal | undefined {
  if (!exec || typeof exec !== "object") return undefined;
  const signal = (exec as { signal?: unknown }).signal;
  return isAbortSignal(signal) ? signal : undefined;
}

/** 在起点/关键 await 后协作检查取消信号；统一转为 AW_DEGRADED 信封由 guarded 输出。 */
export function throwIfAborted(signal: AbortSignal | undefined, label: string): void {
  if (!signal?.aborted) return;
  throw new DomainError(
    "AW_DEGRADED",
    `${label} 已取消：宿主中止信号或插件卸载/热重载`,
    "重试操作；如插件正在热重载请等待加载完成后重试",
  );
}

function errorText(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 160);
}

export class RuntimeLifecycle {
  private phase: LifecyclePhase = "active";
  private readonly active = new Map<number, string>();
  private nextId = 1;
  private readonly controller = new AbortController();
  private drainPromise: Promise<LifecycleDrainResult> | null = null;
  private readonly waiters = new Set<() => void>();
  private readonly drainTimeoutMs: number;

  constructor(options: { drainTimeoutMs?: number } = {}) {
    this.drainTimeoutMs = Math.max(1, options.drainTimeoutMs ?? LIFECYCLE_DRAIN_TIMEOUT_MS);
  }

  get state(): LifecyclePhase {
    return this.phase;
  }

  get pending(): number {
    return this.active.size;
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  get draining(): boolean {
    return this.phase !== "active";
  }

  /** 登记一次在途操作；非 active 状态立即拒绝并带可执行修复建议。 */
  enter(label: string): () => void {
    if (this.phase !== "active") {
      throw new DomainError(
        "AW_DEGRADED",
        `anic-wiki 正在卸载或热重载，已拒绝 ${label} 新调用`,
        "等待宿主完成插件热重载后重试；如持续出现请查看 awiki_status 与宿主日志",
      );
    }
    const id = this.nextId++;
    this.active.set(id, label);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.active.delete(id);
      if (this.phase === "draining") this.notifyWaiters();
    };
  }

  async run<T>(label: string, fn: () => Promise<T> | T): Promise<T> {
    const release = this.enter(label);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  /** 返回浅拷贝的 exec，把宿主 exec.signal 与插件生命周期信号合并，不修改宿主不可变对象。 */
  withSignal(exec: unknown): unknown {
    if (!exec || typeof exec !== "object") return exec;
    const obj = exec as Record<string, unknown>;
    const external = signalOf(obj);
    const combined = this.combine(external);
    if (!combined) return exec;
    try {
      return { ...obj, signal: combined };
    } catch {
      return exec;
    }
  }

  private combine(external: AbortSignal | undefined): AbortSignal | undefined {
    const own = this.controller.signal;
    if (!external) return own;
    if (external === own) return own;
    if (external.aborted) return external;
    if (own.aborted) return own;
    const anyFn = (AbortSignal as unknown as { any?: (signals: AbortSignal[]) => AbortSignal }).any;
    if (typeof anyFn === "function") {
      try {
        return anyFn.call(AbortSignal, [external, own]);
      } catch {
        /* 回退手动桥接 */
      }
    }
    const bridge = new AbortController();
    const onAbort = (): void => {
      external.removeEventListener("abort", onAbort);
      own.removeEventListener("abort", onAbort);
      bridge.abort(
        (external as { reason?: unknown }).reason ?? (own as { reason?: unknown }).reason,
      );
    };
    external.addEventListener("abort", onAbort, { once: true });
    own.addEventListener("abort", onAbort, { once: true });
    if (external.aborted || own.aborted) onAbort();
    return bridge.signal;
  }

  /** 进入 draining、触发取消信号并等待在途操作收敛或超时；重复/并发调用复用同一 Promise。 */
  drain(timeoutMs = this.drainTimeoutMs): Promise<LifecycleDrainResult> {
    if (this.drainPromise) return this.drainPromise;
    if (this.phase === "active") this.phase = "draining";
    this.controller.abort(new Error("anic-wiki plugin disposal"));
    this.drainPromise = new Promise<LifecycleDrainResult>((resolve) => {
      if (this.active.size === 0) {
        this.phase = "drained";
        resolve({ drained: true, remaining: 0, timedOut: false });
        return;
      }
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (timedOut: boolean): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        this.waiters.clear();
        const remaining = this.active.size;
        if (remaining === 0) this.phase = "drained";
        resolve({ drained: remaining === 0, remaining, timedOut });
      };
      timer = setTimeout(
        () => {
          finish(true);
        },
        Math.max(1, timeoutMs),
      );
      (timer as { unref?: () => void }).unref?.();
      this.waiters.add(() => {
        if (this.active.size === 0) finish(false);
      });
    });
    return this.drainPromise;
  }

  /** 清理链完成（即使排空超时也标记 drained），唤醒剩余等待者。 */
  complete(): void {
    this.phase = "drained";
    this.notifyWaiters();
  }

  private notifyWaiters(): void {
    for (const waiter of Array.from(this.waiters)) waiter();
  }
}

export interface RuntimeCleanupParts {
  lifecycle: RuntimeLifecycle;
  logger: HostLogger;
  disposers: Array<() => unknown>;
  session?: { dispose: () => Promise<void> };
  worker?: { stop: () => Promise<void> };
  observability?: { dispose: () => Promise<void> };
  errorBook?: { flush: () => Promise<void> };
  storage?: { dispose: () => void };
  index?: { close: () => void };
  drainTimeoutMs?: number;
}

async function step(logger: HostLogger, label: string, fn: () => unknown): Promise<void> {
  try {
    await fn();
  } catch (err) {
    logger.warn?.(`anic-wiki: 释放${label}失败（已忽略）：${errorText(err)}`);
  }
}

async function runCleanup(parts: RuntimeCleanupParts): Promise<void> {
  const { lifecycle, logger } = parts;
  const drainPromise = lifecycle.drain(parts.drainTimeoutMs);
  // 先逆序撤销宿主注册，阻止新事件/工具/路由进入；异步 disposer 逐个等待，避免并发打散顺序。
  for (const dispose of parts.disposers.splice(0).reverse()) {
    await step(logger, "宿主注册", dispose);
  }
  if (parts.session) await step(logger, "会话集成", () => parts.session?.dispose());
  if (parts.worker) await step(logger, "队列 worker", () => parts.worker?.stop());
  const drain = await drainPromise;
  if (!drain.drained) {
    logger.warn?.(
      `anic-wiki: 卸载排空超时（剩余 ${drain.remaining} 个在途操作），继续完成资源释放`,
    );
  }
  if (parts.observability) {
    await step(logger, "观测运行期", () => parts.observability?.dispose());
  }
  if (parts.errorBook) await step(logger, "错误簿", () => parts.errorBook?.flush());
  if (parts.storage) await step(logger, "存储运行期", () => parts.storage?.dispose());
  if (parts.index) await step(logger, "证据索引", () => parts.index?.close());
  lifecycle.complete();
}

export function createRuntimeCleanup(parts: RuntimeCleanupParts): () => Promise<void> {
  let pending: Promise<void> | null = null;
  return () => {
    if (pending) return pending;
    pending = runCleanup(parts);
    return pending;
  };
}
