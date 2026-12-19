/**
 * 客户端视图选项：从宿主插件配置或运行时全局解析只读 API 前缀、刷新间隔与检索上限。
 * 边界：不访问 Node/Host 模块；不信任外部输入，非法值回落到默认。
 * 质量属性：COMPAT-02、SEC-06、FR-28。
 */
import { UI_MAX_SEARCH_RESULTS, UI_REFRESH_INTERVAL_MS } from "../contracts/constants";
import {
  isValidMaxSearchResults,
  isValidRefreshIntervalMs,
  normalizeRoutePrefix,
} from "../shared/ui-api";
import { resolveUiPrefix } from "./api";

export interface ClientViewOptions {
  prefix?: string;
  refreshIntervalMs?: number;
  maxSearchResults?: number;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function ownMethod(
  candidate: object,
  key: "get" | "subscribe",
): ((...args: unknown[]) => unknown) | undefined {
  if (!Object.hasOwn(candidate, key)) return undefined;
  const value = (candidate as Record<string, unknown>)[key];
  return typeof value === "function" ? (value as (...args: unknown[]) => unknown) : undefined;
}

/**
 * 解包 DSH 同步配置的 volatile 引用（.get()），兼容普通对象与 DSH 配置 Proxy。
 * 仅在自有属性上查找 get/subscribe，避免在 DSH Proxy 上读取任意属性时创建无用的字段引用。
 */
export function unwrapConfigValue(value: unknown): unknown {
  let cur = value;
  for (let i = 0; i < 4; i++) {
    if (cur === null || typeof cur !== "object") break;
    const get = ownMethod(cur, "get");
    if (!get) break;
    try {
      const next = get.call(cur);
      if (next === cur) break;
      cur = next;
    } catch {
      return undefined;
    }
  }
  return cur;
}

/** 只接受以单个 / 开头、由字母数字/下划线/短横/斜杠组成的同源相对前缀。 */
export function validRoutePrefix(value: unknown): string | undefined {
  return normalizeRoutePrefix(value);
}

/** 从 Cordis 客户端插件配置（{ui:{...}} 或扁平字段）提取选项；缺失/非法则省略以走默认。 */
export function readClientViewOptions(config: unknown): ClientViewOptions {
  const root = asRecord(unwrapConfigValue(config));
  if (!root) return {};
  const ui = asRecord(unwrapConfigValue(root.ui)) ?? root;
  const out: ClientViewOptions = {};
  const prefix = validRoutePrefix(ui.routePrefix ?? root.routePrefix);
  if (prefix) out.prefix = prefix;
  // 与服务端 normalizeConfig 同语义：0 禁用轮询，或 [500, 60000] 内整数；其余忽略走默认。
  const refresh = ui.refreshIntervalMs ?? root.refreshIntervalMs;
  if (isValidRefreshIntervalMs(refresh)) out.refreshIntervalMs = refresh;
  const max = ui.maxSearchResults ?? root.maxSearchResults;
  if (isValidMaxSearchResults(max)) out.maxSearchResults = max;
  return out;
}

/**
 * 订阅 DSH 同步配置引用的变化；配置不是引用或订阅失败时静默退化为静态快照。
 * @returns 幂等清理函数。
 */
export function watchClientViewOptions(config: unknown, listener: () => void): () => void {
  const disposers: Array<() => void> = [];
  const seen = new Set<object>();
  const add = (candidate: unknown): void => {
    if (candidate === null || typeof candidate !== "object" || seen.has(candidate)) return;
    seen.add(candidate);
    const subscribe = ownMethod(candidate, "subscribe");
    if (!subscribe) return;
    try {
      const d = subscribe.call(candidate, listener);
      if (typeof d === "function") disposers.push(d as () => void);
    } catch {
      /* 订阅失败时保持当前快照 */
    }
  };
  add(config);
  const root = asRecord(unwrapConfigValue(config));
  if (root) {
    add(root.ui);
    add(unwrapConfigValue(root.ui));
  }
  return () => {
    for (const d of disposers.splice(0)) {
      try {
        d();
      } catch {
        /* 清理失败不阻断 */
      }
    }
  };
}

/** 视图默认选项：前缀来自运行时全局或默认值；刷新间隔与检索上限走共享常量。 */
export function defaultClientViewOptions(): Required<ClientViewOptions> {
  return {
    prefix: resolveUiPrefix(),
    refreshIntervalMs: UI_REFRESH_INTERVAL_MS,
    maxSearchResults: UI_MAX_SEARCH_RESULTS,
  };
}

/** 宿主可观测源的最小接口（与 DSH HostObservable 结构兼容，不依赖宿主类型）。 */
export interface ClientViewOptionsObservable {
  getSnapshot(): ClientViewOptions;
  subscribe(listener: () => void): () => void;
}

export interface ClientViewOptionsSource extends ClientViewOptionsObservable {
  dispose(): void;
}

function sameViewOptions(a: ClientViewOptions, b: ClientViewOptions): boolean {
  return (
    a.prefix === b.prefix &&
    a.refreshIntervalMs === b.refreshIntervalMs &&
    a.maxSearchResults === b.maxSearchResults
  );
}

/**
 * 把 DSH 同步配置包装成稳定可观测源：值不变时 getSnapshot 返回同一对象且不通知；
 * 首个订阅者出现时挂载宿主订阅，最后一个订阅者离开时自动清理，dispose 可强制释放。
 */
export function createClientViewOptionsSource(config: unknown): ClientViewOptionsSource {
  let snapshot: ClientViewOptions = Object.freeze(readClientViewOptions(config));
  let stopWatch: (() => void) | null = null;
  let disposed = false;
  const listeners = new Set<() => void>();

  const refresh = (): void => {
    if (disposed) return;
    const next = readClientViewOptions(config);
    if (sameViewOptions(snapshot, next)) return;
    snapshot = Object.freeze(next);
    for (const listener of Array.from(listeners)) {
      try {
        listener();
      } catch {
        /* 单个订阅者异常不阻断其他订阅者 */
      }
    }
  };

  const stop = (): void => {
    const fn = stopWatch;
    stopWatch = null;
    if (fn) {
      try {
        fn();
      } catch {
        /* 清理失败不阻断 */
      }
    }
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      if (disposed) return () => undefined;
      listeners.add(listener);
      if (listeners.size === 1) {
        stopWatch = watchClientViewOptions(config, refresh);
        refresh();
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        if (!listeners.delete(listener)) return;
        if (listeners.size === 0) stop();
      };
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      listeners.clear();
      stop();
    },
  };
}
