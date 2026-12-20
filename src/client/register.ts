/**
 * DSH 客户端槽位注册：会话页签 conversation.view + 左侧栏入口 sidebar.panellist + 全局面板 main。
 * 边界：只调用 ctx.slots / 可选 ctx.get('layout')；不访问 DOM/存储；不 import node:* 或 @deepseek-ai/*。
 * 失败模式：单槽位注册异常只 WARN，不阻断其他槽位；无 main 槽位时不注册侧栏行避免死链；清理幂等。
 * 质量属性：FR-28、COMPAT-02、SEC-06、REL-05、MNT-01。
 */
import type { ComponentType } from "react";
import { createClientViewOptionsSource } from "./options";
import {
  PANEL_ID,
  PANEL_LABEL,
  PANEL_ORDER,
  SETTINGS_SECTION_ID,
  SETTINGS_SECTION_LABEL,
  SETTINGS_SECTION_ORDER,
  VIEW_ID,
  VIEW_ORDER,
  VIEW_TITLE,
} from "./ids";
import {
  AnicWikiMainPanel,
  AnicWikiSettingsIcon,
  AnicWikiSettingsSection,
  AnicWikiSidebarIcon,
  AnicWikiSlotView,
} from "./surfaces";

import { captureDisposer, disposeAll, errorText, warn, type MaybeDisposer } from "./register-utils";
import type { ClientLayoutService, ClientPluginContext } from "./types";

export { inject } from "./types";
export type { ClientLayoutService, ClientPluginContext, ClientSlotsService } from "./types";

export interface ClientViewConfig {
  ui?: {
    routePrefix?: string;
    refreshIntervalMs?: number;
    maxSearchResults?: number;
    [key: string]: unknown;
  };
  routePrefix?: string;
  refreshIntervalMs?: number;
  maxSearchResults?: number;
  [key: string]: unknown;
}

interface RegistrationResult {
  ok: boolean;
  dispose?: MaybeDisposer;
}

function resolveLayout(ctx: ClientPluginContext): ClientLayoutService | undefined {
  try {
    const viaGet = typeof ctx.get === "function" ? ctx.get("layout") : undefined;
    const candidate = viaGet ?? ctx.layout;
    return candidate !== null && typeof candidate === "object"
      ? (candidate as ClientLayoutService)
      : undefined;
  } catch {
    return undefined;
  }
}

/** 注册单个 slot entry：优先声明感知的 slots.inject，返回包装后的幂等 disposer。 */
function registerSlotEntry(
  ctx: ClientPluginContext,
  entry: Record<string, unknown>,
  component: ComponentType<never>,
  release?: () => void,
): RegistrationResult {
  const slots = ctx.slots;
  if (!slots || typeof slots !== "object" || typeof slots.register !== "function") {
    release?.();
    return { ok: false };
  }
  const wrap =
    (hostDisposer: MaybeDisposer): (() => void) =>
    () => {
      try {
        hostDisposer?.();
      } finally {
        release?.();
      }
    };
  try {
    const register = () => slots.register!(entry, component);
    if (typeof slots.inject === "function") {
      const d = captureDisposer(slots.inject(String(entry.name), register));
      return { ok: true, dispose: wrap(d) };
    }
    const d = captureDisposer(register());
    return { ok: true, dispose: wrap(d) };
  } catch (err) {
    release?.();
    warn(ctx, `anic-wiki: 客户端槽位 ${String(entry.name)} 注册失败：${errorText(err)}`);
    return { ok: false };
  }
}

/** 会话视图页签注册：等待 conversation.view 声明后注册稳定组件，配置经 entry inject hooks 投影。 */
export function registerRealView(ctx: ClientPluginContext, config?: unknown): RegistrationResult {
  const source = createClientViewOptionsSource(config);
  const entry: Record<string, unknown> = {
    name: "conversation.view",
    id: VIEW_ID,
    order: VIEW_ORDER,
    label: () => VIEW_TITLE,
    inject: () => ({ hooks: { viewOptions: source } }),
  };
  return registerSlotEntry(ctx, entry, AnicWikiSlotView as ComponentType<never>, () =>
    source.dispose(),
  );
}

/**
 * 全局面板注册：main.keyed 与 sidebar.panellist 同 id。
 * 仅当 main 已成功注册时才挂载左侧栏行，避免点击后 layout.selectPanel 抛未注册错误；
 * 槽位可延迟声明，两个方向就绪后自动补齐；卸载时全部撤回并释放配置源。
 */
export function registerGlobalPanel(
  ctx: ClientPluginContext,
  config?: unknown,
): RegistrationResult {
  const slots = ctx.slots;
  if (!slots || typeof slots !== "object" || typeof slots.register !== "function") {
    return { ok: false };
  }
  const source = createClientViewOptionsSource(config);
  const buildClosePanel = (): (() => void) | undefined => {
    const layout = resolveLayout(ctx);
    const selectPanel =
      typeof layout?.selectPanel === "function" ? layout.selectPanel.bind(layout) : undefined;
    if (!selectPanel) return undefined;
    return () => {
      try {
        selectPanel(null);
      } catch (err) {
        warn(ctx, `anic-wiki: 返回会话失败：${errorText(err)}`);
      }
    };
  };

  let closed = false;
  let mainMounted = false;
  let sidebarReady = false;
  let sidebarMounted = false;
  let mainEntryDispose: MaybeDisposer;
  let sidebarEntryDispose: MaybeDisposer;

  const releaseMainEntry = (): void => {
    const d = mainEntryDispose;
    mainEntryDispose = undefined;
    mainMounted = false;
    if (d) {
      try {
        d();
      } catch {
        /* 宿主已卸载时忽略 */
      }
    }
  };
  const unmountSidebar = (): void => {
    const d = sidebarEntryDispose;
    sidebarEntryDispose = undefined;
    sidebarMounted = false;
    if (d) {
      try {
        d();
      } catch {
        /* 宿主已卸载时忽略 */
      }
    }
  };
  const mountSidebar = (): void => {
    if (closed || !mainMounted || !sidebarReady || sidebarMounted) return;
    try {
      const sidebarEntry = {
        name: "sidebar.panellist",
        id: PANEL_ID,
        order: PANEL_ORDER,
        label: () => PANEL_LABEL,
      };
      const d = captureDisposer(
        slots.register!(sidebarEntry, AnicWikiSidebarIcon as ComponentType<never>),
      );
      sidebarEntryDispose = d;
      sidebarMounted = true;
    } catch (err) {
      warn(ctx, `anic-wiki: 左侧栏入口注册失败：${errorText(err)}`);
    }
  };
  const mainEntry: Record<string, unknown> = {
    name: "main",
    key: PANEL_ID,
    inject: () => {
      const injected: Record<string, unknown> = { hooks: { viewOptions: source } };
      const closePanel = buildClosePanel();
      if (closePanel) injected.closePanel = closePanel;
      return injected;
    },
  };
  const setupMain = (): (() => void) | undefined => {
    if (closed) return undefined;
    try {
      const d = captureDisposer(
        slots.register!(mainEntry, AnicWikiMainPanel as ComponentType<never>),
      );
      mainEntryDispose = d;
      mainMounted = true;
      mountSidebar();
    } catch (err) {
      warn(ctx, `anic-wiki: 全局面板注册失败：${errorText(err)}`);
      return undefined;
    }
    return () => {
      releaseMainEntry();
      unmountSidebar();
    };
  };
  const setupSidebar = (): (() => void) => {
    if (!closed) {
      sidebarReady = true;
      mountSidebar();
    }
    return () => {
      sidebarReady = false;
      unmountSidebar();
    };
  };

  let dispose: MaybeDisposer;
  try {
    if (typeof slots.inject === "function") {
      const mainInjectDispose = captureDisposer(slots.inject("main", setupMain));
      const sidebarInjectDispose = captureDisposer(slots.inject("sidebar.panellist", setupSidebar));
      let disposed = false;
      dispose = () => {
        if (disposed) return;
        disposed = true;
        closed = true;
        unmountSidebar();
        releaseMainEntry();
        disposeAll([mainInjectDispose, sidebarInjectDispose]);
        source.dispose();
      };
    } else {
      const d = captureDisposer(
        slots.register!(mainEntry, AnicWikiMainPanel as ComponentType<never>),
      );
      mainEntryDispose = d;
      mainMounted = true;
      sidebarReady = true;
      mountSidebar();
      let disposed = false;
      dispose = () => {
        if (disposed) return;
        disposed = true;
        closed = true;
        unmountSidebar();
        releaseMainEntry();
        source.dispose();
      };
    }
  } catch (err) {
    closed = true;
    unmountSidebar();
    releaseMainEntry();
    source.dispose();
    warn(ctx, `anic-wiki: 全局面板注册失败：${errorText(err)}`);
    return { ok: false };
  }
  return { ok: true, dispose };
}

/**
 * DSH 官方设置面板分区注册：settings.section（内容）+ settings.section.icon（导航图标）。
 * 两个槽位共用 id=anic-wiki；内容分区初始打开“设置”页。若宿主未声明设置槽位，slots.inject 不触发，
 * 不影响会话页签/侧栏入口；任一注册异常仅 WARN，不阻断其他槽位。
 */
export function registerSettingsSection(
  ctx: ClientPluginContext,
  config?: unknown,
): RegistrationResult {
  const source = createClientViewOptionsSource(config);
  const sectionEntry: Record<string, unknown> = {
    name: "settings.section",
    id: SETTINGS_SECTION_ID,
    order: SETTINGS_SECTION_ORDER,
    label: () => SETTINGS_SECTION_LABEL,
    inject: () => ({ hooks: { viewOptions: source } }),
  };
  const iconEntry: Record<string, unknown> = {
    name: "settings.section.icon",
    id: SETTINGS_SECTION_ID,
    order: SETTINGS_SECTION_ORDER,
    label: () => VIEW_TITLE,
  };
  const sectionResult = registerSlotEntry(
    ctx,
    sectionEntry,
    AnicWikiSettingsSection as ComponentType<never>,
  );
  const iconResult = registerSlotEntry(
    ctx,
    iconEntry,
    AnicWikiSettingsIcon as ComponentType<never>,
  );
  const disposers = [sectionResult.dispose, iconResult.dispose].filter(
    (d): d is () => void => typeof d === "function",
  );
  if (disposers.length === 0) {
    source.dispose();
    return { ok: false };
  }
  let disposed = false;
  return {
    ok: true,
    dispose: () => {
      if (disposed) return;
      disposed = true;
      disposeAll(disposers.reverse());
      source.dispose();
    },
  };
}

/**
 * Cordis 客户端插件主体：由真实 DSH 客户端模块加载器调用。
 * 返回幂等清理函数（注销宿主注册并释放配置观测源；slots.inject 的清理由宿主 fiber 管理）。
 */
export function apply(
  ctx: ClientPluginContext,
  config: ClientViewConfig = {},
): (() => void) | undefined {
  const viewResult = registerRealView(ctx, config);
  const panelResult = registerGlobalPanel(ctx, config);
  const settingsResult = registerSettingsSection(ctx, config);
  if (!viewResult.ok) warn(ctx, "anic-wiki: 未发现可用的 conversation.view 插槽，会话页签不显示");
  if (!panelResult.ok) {
    warn(ctx, "anic-wiki: 未发现可用的 main/sidebar.panellist 插槽，左侧栏入口不显示");
  }
  if (!settingsResult.ok) {
    warn(ctx, "anic-wiki: 未发现可用的 settings.section 插槽，宿主设置分区不显示");
  }
  const disposers = [viewResult.dispose, panelResult.dispose, settingsResult.dispose].filter(
    (d): d is () => void => typeof d === "function",
  );
  if (disposers.length === 0) return undefined;
  let disposed = false;
  const cleanup = (): void => {
    if (disposed) return;
    disposed = true;
    disposeAll(disposers.reverse());
  };
  if (typeof ctx.effect === "function") {
    try {
      ctx.effect(() => cleanup, "anic-wiki: client entries");
    } catch (err) {
      warn(ctx, `anic-wiki: 生命周期清理注册失败，退回返回式清理：${errorText(err)}`);
    }
  }
  return cleanup;
}
