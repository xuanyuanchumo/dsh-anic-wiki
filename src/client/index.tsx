/**
 * 客户端入口：真实 DSH 客户端插件（Cordis apply/inject）向 conversation.view 槽位注册只读工作台。
 * 职责：apply(ctx, config) 通过 ctx.slots.inject + ctx.slots.register 注册页签；兼容旧宿主 activate/deactivate。
 * 边界：不直接 import node:* 或 @deepseek-ai/*；不写 DOM 全局样式；不访问存储；同一 ctx 只注册一次。
 * 失败模式：slots 缺失/注册抛错时静默降级为不显示 UI（不阻断 Host）；旧兼容路径 deactivate 幂等。
 * 质量属性：FR-28、COMPAT-02、SEC-06、REL-05。
 */
import { useEffect, useState, type ComponentType } from "react";
import { Workbench, type WorkbenchProps } from "./workbench";
import {
  createClientViewOptionsSource,
  readClientViewOptions,
  watchClientViewOptions,
  type ClientViewOptions,
} from "./options";

export { Workbench } from "./workbench";
export { createUiApi, UiApiError, resolveUiPrefix } from "./api";
export { readClientViewOptions } from "./options";

export const PLUGIN_ID = "dsh-anic-wiki";
export const PLUGIN_NAME = "anic-wiki";
export const VIEW_ID = "anic-wiki";
export const VIEW_TITLE = "Anic Wiki/知识库";
export const VIEW_ORDER = 60;

/** DSH 客户端 Cordis 服务依赖（真实 DSH 0.3 `ctx.slots` 由 ui-renderer 提供）。 */
export const inject = ["slots"] as const;

export interface ClientSlotsService {
  inject?(slot: string, factory: () => unknown): unknown;
  register?(entry: Record<string, unknown>, component: ComponentType<never>): unknown;
}

export interface ClientPluginContext {
  slots?: ClientSlotsService;
  effect?(fn: () => unknown, label?: string): unknown;
  logger?: { warn?(message: string): void };
  get?(name: string): unknown;
  [key: string]: unknown;
}

type MaybeDisposer = (() => void) | null | undefined;

export interface ClientViewConfig {
  ui?: ClientViewOptionsLike;
  routePrefix?: string;
  refreshIntervalMs?: number;
  maxSearchResults?: number;
  [key: string]: unknown;
}

interface ClientViewOptionsLike {
  routePrefix?: string;
  refreshIntervalMs?: number;
  maxSearchResults?: number;
  [key: string]: unknown;
}

/** 由选项构造稳定的 React 视图组件；闭包把配置传给 Workbench（兼容旧宿主/测试）。 */
export function createViewComponent(
  options: Partial<WorkbenchProps> = {},
  config?: unknown,
): ComponentType<Record<string, never>> {
  return function AnicWikiView() {
    const [resolved, setResolved] = useState<Partial<WorkbenchProps>>(options);
    useEffect(() => {
      if (config === undefined) return undefined;
      let active = true;
      const stop = watchClientViewOptions(config, () => {
        if (active) setResolved(readClientViewOptions(config));
      });
      return () => {
        active = false;
        stop();
      };
    }, [config]);
    return <Workbench {...resolved} />;
  };
}

/** DSH 渲染器注入的 selector hook 形状：源快照经 selector 投影为组件 props。 */
export type ClientViewOptionsHook = <T>(selector: (snapshot: ClientViewOptions) => T) => T;

export interface AnicWikiSlotViewProps {
  useViewOptions?: ClientViewOptionsHook;
}

const EMPTY_VIEW_OPTIONS: ClientViewOptions = Object.freeze({});

function useFallbackViewOptions<T>(selector: (snapshot: ClientViewOptions) => T): T {
  return selector(EMPTY_VIEW_OPTIONS);
}

function selectAllViewOptions(snapshot: ClientViewOptions): ClientViewOptions {
  return snapshot;
}

/**
 * 官方 slots 规范的稳定模块级视图组件：组件不接触 ctx，配置通过 entry inject 的
 * `hooks.viewOptions` observable source 由渲染器绑定为 `useViewOptions(selector)` prop。
 * 旧宿主未注入该 hook 时回落到默认选项，保持只读工作台可用。
 */
export function AnicWikiSlotView({
  useViewOptions = useFallbackViewOptions,
}: AnicWikiSlotViewProps = {}): ReturnType<typeof Workbench> {
  const resolved = useViewOptions(selectAllViewOptions);
  return <Workbench {...resolved} />;
}

function warn(ctx: ClientPluginContext, message: string): void {
  try {
    ctx.logger?.warn?.(message);
  } catch {
    /* 日志失败不影响 UI 降级 */
  }
}

function captureDisposer(value: unknown): MaybeDisposer {
  return typeof value === "function" ? (value as () => void) : undefined;
}

/** 真实 DSH 0.3 slot 注册：等待 conversation.view 声明后注册稳定组件，配置经 entry inject hooks 投影。 */
function registerRealView(
  ctx: ClientPluginContext,
  config?: unknown,
): { ok: boolean; dispose?: MaybeDisposer } {
  const slots = ctx.slots;
  if (!slots || typeof slots !== "object" || typeof slots.register !== "function") {
    return { ok: false };
  }
  const source = createClientViewOptionsSource(config);
  let released = false;
  const release = (): void => {
    if (released) return;
    released = true;
    source.dispose();
  };
  const entry: Record<string, unknown> = {
    name: "conversation.view",
    id: VIEW_ID,
    order: VIEW_ORDER,
    label: () => VIEW_TITLE,
    inject: () => ({ hooks: { viewOptions: source } }),
  };
  const wrap =
    (hostDisposer: MaybeDisposer): (() => void) =>
    () => {
      try {
        hostDisposer?.();
      } finally {
        release();
      }
    };
  try {
    const register = () => slots.register!(entry, AnicWikiSlotView as ComponentType<never>);
    if (typeof slots.inject === "function") {
      const d = captureDisposer(slots.inject("conversation.view", register));
      return { ok: true, dispose: wrap(d) };
    }
    const d = captureDisposer(register());
    return { ok: true, dispose: wrap(d) };
  } catch (err) {
    release();
    warn(ctx, `anic-wiki: 客户端视图注册失败：${err instanceof Error ? err.message : String(err)}`);
    return { ok: false };
  }
}

/**
 * Cordis 客户端插件主体：由真实 DSH 客户端模块加载器调用。
 * 返回清理函数（注销宿主注册并释放配置观测源；slots.inject 的清理由宿主 fiber 管理）。
 */
export function apply(
  ctx: ClientPluginContext,
  config: ClientViewConfig = {},
): (() => void) | undefined {
  const result = registerRealView(ctx, config);
  if (!result.ok) warn(ctx, "anic-wiki: 未发现可用的 conversation.view 插槽，工作台不显示");
  return result.dispose ?? undefined;
}

/* ------------------------------ 旧宿主兼容路径 ------------------------------ */

type RegisterFn = (def: Record<string, unknown>) => unknown;
let legacyDisposer: MaybeDisposer = null;

function asRegister(value: unknown): RegisterFn | null {
  if (!value || typeof value !== "object") return null;
  const obj = value as Record<string, unknown>;
  for (const key of ["register", "add", "registerView", "registerTab"]) {
    if (typeof obj[key] === "function") return (obj[key] as RegisterFn).bind(obj);
  }
  if (typeof value === "function") return value as RegisterFn;
  return null;
}

function findLegacyRegister(clientCtx: unknown): RegisterFn | null {
  if (!clientCtx || typeof clientCtx !== "object") return null;
  const ctx = clientCtx as Record<string, unknown>;
  if (typeof ctx.registerConversationView === "function")
    return ctx.registerConversationView as RegisterFn;
  if (typeof ctx.registerView === "function") return ctx.registerView as RegisterFn;
  const get = ctx.get;
  if (typeof get === "function") {
    for (const name of [
      "conversationViews",
      "uiSlots",
      "ui-slots",
      "views",
      "conversationViewTabs",
    ]) {
      try {
        const reg = asRegister((get as (n: string) => unknown).call(ctx, name));
        if (reg) return reg;
      } catch {
        /* 继续探测下一个服务名 */
      }
    }
  }
  for (const key of ["uiSlots", "conversationViews", "views", "conversationViewTabs"]) {
    const reg = asRegister(ctx[key]);
    if (reg) return reg;
  }
  return null;
}

export interface ActivateResult {
  ok: boolean;
  reason?: string;
}

/**
 * 兼容旧宿主/测试的显式激活入口。真实 DSH 客户端走 Cordis `apply`，不调用此函数。
 * 对带真实 `slots.inject` + `slots.register` 的上下文，也按真实两参数契约注册。
 */
export function activate(clientCtx?: unknown, config: ClientViewConfig = {}): ActivateResult {
  deactivate();
  try {
    const ctx = (clientCtx ?? {}) as ClientPluginContext;
    const slots = ctx.slots;
    if (slots && typeof slots.register === "function" && typeof slots.inject === "function") {
      const result = registerRealView(ctx, config);
      if (!result.ok) return { ok: false, reason: "slots_unavailable" };
      legacyDisposer = result.dispose ?? null;
      return { ok: true };
    }
    const reg = findLegacyRegister(clientCtx);
    if (!reg) return { ok: false, reason: "slots_unavailable" };
    const options = readClientViewOptions(config);
    const def = {
      id: VIEW_ID,
      slot: "conversation.view",
      title: VIEW_TITLE,
      label: VIEW_TITLE,
      component: Workbench,
      render: () => <Workbench {...options} />,
    };
    legacyDisposer = captureDisposer(reg(def)) ?? null;
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : "activate_failed" };
  }
}

/** 兼容旧路径卸载：移除旧 disposer，清空引用；幂等。 */
export function deactivate(): void {
  const d = legacyDisposer;
  legacyDisposer = null;
  if (d) {
    try {
      d();
    } catch {
      /* 宿主已卸载时忽略 */
    }
  }
}

export function isActivated(): boolean {
  return legacyDisposer !== null;
}
