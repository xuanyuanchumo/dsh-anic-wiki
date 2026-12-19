/**
 * 客户端视图选项：从宿主插件配置或运行时全局解析只读 API 前缀、刷新间隔与检索上限。
 * 边界：不访问 Node/Host 模块；不信任外部输入，非法值回落到默认。
 * 质量属性：COMPAT-02、SEC-06、FR-28。
 */
import { UI_MAX_SEARCH_RESULTS, UI_REFRESH_INTERVAL_MS } from "../contracts/constants";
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

/** 解包 DSH 同步配置的 volatile 引用（.get()），兼容普通对象与代理。 */
export function unwrapConfigValue(value: unknown): unknown {
  let cur = value;
  for (let i = 0; i < 4; i++) {
    if (cur === null || (typeof cur !== "object" && typeof cur !== "function")) break;
    const get = (cur as { get?: unknown }).get;
    if (typeof get !== "function") break;
    try {
      cur = (get as () => unknown).call(cur);
    } catch {
      return undefined;
    }
  }
  return cur;
}

/** 只接受以单个 / 开头、由字母数字/下划线/短横/斜杠组成的同源相对前缀。 */
export function validRoutePrefix(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!/^\/[a-z0-9/_-]+$/i.test(trimmed)) return undefined;
  return trimmed;
}

/** 从 Cordis 客户端插件配置（{ui:{...}} 或扁平字段）提取选项；缺失/非法则省略以走默认。 */
export function readClientViewOptions(config: unknown): ClientViewOptions {
  const root = asRecord(unwrapConfigValue(config));
  if (!root) return {};
  const ui = asRecord(unwrapConfigValue(root.ui)) ?? root;
  const out: ClientViewOptions = {};
  const prefix = validRoutePrefix(ui.routePrefix ?? root.routePrefix);
  if (prefix) out.prefix = prefix;
  const refresh = ui.refreshIntervalMs ?? root.refreshIntervalMs;
  if (typeof refresh === "number" && Number.isFinite(refresh)) {
    out.refreshIntervalMs = Math.max(0, Math.min(60_000, Math.floor(refresh)));
  }
  const max = ui.maxSearchResults ?? root.maxSearchResults;
  if (typeof max === "number" && Number.isFinite(max)) {
    out.maxSearchResults = Math.max(1, Math.min(UI_MAX_SEARCH_RESULTS, Math.floor(max)));
  }
  return out;
}

/**
 * 订阅 DSH 同步配置引用的变化；配置不是引用或订阅失败时静默退化为静态快照。
 * @returns 幂等清理函数。
 */
export function watchClientViewOptions(config: unknown, listener: () => void): () => void {
  const disposers: Array<() => void> = [];
  const add = (candidate: unknown): void => {
    if (candidate === null || typeof candidate !== "object") return;
    const subscribe = (candidate as { subscribe?: unknown }).subscribe;
    if (typeof subscribe !== "function") return;
    try {
      const d = (subscribe as (fn: () => void) => unknown).call(candidate, listener);
      if (typeof d === "function") disposers.push(d as () => void);
    } catch {
      /* 订阅失败时保持当前快照 */
    }
  };
  add(config);
  const root = asRecord(config);
  if (root) add(root.ui);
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
