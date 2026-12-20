/**
 * 客户端入口：导出 Cordis 插件 apply/inject、稳定槽位组件与旧宿主兼容入口。
 * 职责：装配 register.ts 的真实 DSH 槽位注册；保留 createViewComponent 与 legacy activate/deactivate。
 * 边界：不直接 import node:* 或 @deepseek-ai/*；不写 DOM 全局样式；不访问存储。
 * 失败模式：真实注册逐槽位降级（见 register.ts）；旧兼容路径 deactivate 幂等。
 * 质量属性：FR-28、COMPAT-02、SEC-06、REL-05。
 */
import { useEffect, useState, type ComponentType } from "react";
import { Workbench, type WorkbenchProps } from "./workbench";
import { readClientViewOptions, watchClientViewOptions } from "./options";
import { registerRealView, type ClientPluginContext, type ClientViewConfig } from "./register";
import { VIEW_ID, VIEW_TITLE } from "./ids";

export { Workbench } from "./workbench";
export { createUiApi, UiApiError, resolveUiPrefix } from "./api";
export { readClientViewOptions } from "./options";
export {
  PANEL_ID,
  PANEL_LABEL,
  PANEL_ORDER,
  PLUGIN_ID,
  PLUGIN_NAME,
  SETTINGS_SECTION_ID,
  SETTINGS_SECTION_LABEL,
  SETTINGS_SECTION_ORDER,
  VIEW_ID,
  VIEW_ORDER,
  VIEW_TITLE,
} from "./ids";
export {
  apply,
  inject,
  registerGlobalPanel,
  registerRealView,
  registerSettingsSection,
} from "./register";
export type {
  ClientLayoutService,
  ClientPluginContext,
  ClientSlotsService,
  ClientViewConfig,
} from "./register";
export {
  AnicWikiMainPanel,
  AnicWikiSettingsIcon,
  AnicWikiSettingsSection,
  AnicWikiSidebarIcon,
  AnicWikiSlotView,
} from "./surfaces";
export type {
  AnicWikiMainPanelProps,
  AnicWikiSettingsSectionProps,
  AnicWikiSidebarIconProps,
  AnicWikiSlotViewProps,
  ClientViewOptionsHook,
} from "./surfaces";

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

/* ------------------------------ 旧宿主兼容路径 ------------------------------ */

type RegisterFn = (def: Record<string, unknown>) => unknown;
type MaybeDisposer = (() => void) | null | undefined;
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
 * 对带真实 `slots.inject` + `slots.register` 的上下文，也按真实两参数契约注册会话页签。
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
    const d = reg(def);
    legacyDisposer = typeof d === "function" ? (d as () => void) : null;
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
