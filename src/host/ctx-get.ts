/**
 * Cordis 安全访问助手（可选服务只经 ctx.get，永不触碰未声明属性）。
 * 职责：getService/safeEffect/safeOn/logger 回退。
 * 边界：不缓存服务；不改变宿主 API 语义。
 * 失败模式：缺失/抛错返回 undefined；注册失败只记日志不抛出。
 * 质量属性：COMPAT-02、EXT-03、REL-05。
 */
export interface HostLogger {
  info?(message: string): void;
  warn?(message: string): void;
  error?(message: string): void;
}

export interface HostCtxLike {
  get?: (name: string) => unknown;
  on?: (event: string, handler: (...args: any[]) => unknown) => unknown;
  effect?: (fn: () => unknown, label?: string) => unknown;
  logger?: ((scope: string) => HostLogger) | HostLogger;
}

export function getService(ctx: unknown, name: string): any {
  if (!ctx || typeof name !== "string") return undefined;
  const c = ctx as HostCtxLike;
  try {
    if (typeof c.get === "function") return c.get(name);
  } catch {
    return undefined;
  }
  try {
    return (ctx as Record<string, unknown>)[name];
  } catch {
    return undefined;
  }
}

export function resolveLogger(ctx: unknown): HostLogger {
  const c = ctx as HostCtxLike | undefined;
  try {
    if (typeof c?.logger === "function") {
      const scoped = c.logger("anic-wiki");
      if (scoped && typeof scoped === "object") return scoped;
    }
  } catch {
    // fall through
  }
  const direct = getService(ctx, "logger");
  if (direct && typeof direct === "object") return direct as HostLogger;
  return { info: () => undefined, warn: () => undefined, error: () => undefined };
}

export function safeEffect(ctx: unknown, fn: () => unknown, label = "effect"): () => void {
  const c = ctx as HostCtxLike | undefined;
  if (typeof c?.effect === "function") {
    try {
      const d = c.effect(fn, label);
      if (typeof d === "function") return d as () => void;
      return () => undefined;
    } catch {
      return () => undefined;
    }
  }
  try {
    const d = fn();
    return typeof d === "function" ? (d as () => void) : () => undefined;
  } catch {
    return () => undefined;
  }
}

export function safeOn(
  ctx: unknown,
  event: string,
  handler: (...args: any[]) => unknown,
  logger?: HostLogger,
): (() => void) | null {
  const c = ctx as HostCtxLike | undefined;
  if (typeof c?.on !== "function") return null;
  try {
    const d = c.on(event, handler);
    return typeof d === "function" ? (d as () => void) : () => undefined;
  } catch (err) {
    logger?.warn?.(
      `anic-wiki: on(${event}) 注册失败：${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}

export function safeRegister(fn: () => unknown, label: string, logger?: HostLogger): unknown {
  try {
    return fn();
  } catch (err) {
    logger?.warn?.(
      `anic-wiki: ${label} 注册失败（宿主 API 可能已变更）：${err instanceof Error ? err.message : String(err)}`,
    );
    return undefined;
  }
}
