// @vitest-environment jsdom
/**
 * 左侧栏入口与全局面板槽位测试：main/sidebar 同 id、就绪顺序、降级、layout 返回会话与清理。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { createElement, useSyncExternalStore, type ComponentType } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import {
  AnicWikiMainPanel,
  AnicWikiSettingsIcon,
  AnicWikiSettingsSection,
  AnicWikiSidebarIcon,
  apply,
  inject,
  PANEL_ID,
  PANEL_LABEL,
  PANEL_ORDER,
  PLUGIN_ID,
  SETTINGS_SECTION_ID,
  SETTINGS_SECTION_LABEL,
  SETTINGS_SECTION_ORDER,
  type ClientPluginContext,
} from "../../src/client/index";
import type { ClientViewOptions } from "../../src/client/options";
import type { StatusDto } from "../../src/shared/dto";

interface ViewOptionsSourceLike {
  getSnapshot: () => ClientViewOptions;
  subscribe: (listener: () => void) => () => void;
}

interface EntryRecord {
  slot: string;
  entry: Record<string, unknown>;
  component: ComponentType<never>;
  dispose: ReturnType<typeof vi.fn>;
}

interface PendingInject {
  factory: () => unknown;
  cleanup?: unknown;
}

function makeSlotsHost(
  initialDeclared: string[],
  layout?: { selectPanel: (id: string | null) => void },
) {
  const declared = new Set(initialDeclared);
  const pending = new Map<string, PendingInject[]>();
  const entries: EntryRecord[] = [];
  const injectCalls: string[] = [];
  const register = vi.fn(
    (slot: string, entry: Record<string, unknown>, component: ComponentType<never>) => {
      if (!declared.has(slot)) throw new Error(`slot ${slot} not declared`);
      const dispose = vi.fn();
      entries.push({ slot, entry, component, dispose });
      return dispose;
    },
  );
  const slots = {
    inject: vi.fn((slot: string, factory: () => unknown) => {
      injectCalls.push(slot);
      if (declared.has(slot)) {
        const cleanup = factory();
        return () => {
          if (typeof cleanup === "function") cleanup();
        };
      }
      const item: PendingInject = { factory };
      pending.set(slot, [...(pending.get(slot) ?? []), item]);
      return () => {
        pending.set(
          slot,
          (pending.get(slot) ?? []).filter((p) => p !== item),
        );
      };
    }),
    register: (entry: Record<string, unknown>, component: ComponentType<never>) =>
      register(String(entry.name), entry, component),
  };
  const declare = (slot: string): void => {
    declared.add(slot);
    for (const item of pending.get(slot) ?? []) {
      const cleanup = item.factory();
      item.cleanup = cleanup;
    }
    pending.delete(slot);
  };
  const ctx: ClientPluginContext = {
    slots,
    get: (name: string) => (name === "layout" ? layout : undefined),
  };
  const bySlot = (slot: string): EntryRecord | undefined => entries.find((e) => e.slot === slot);
  return { ctx, entries, register, injectCalls, declare, bySlot, slots };
}

const statusDto: StatusDto = {
  version: "0.1.0",
  host: {
    version: "0.3.0-rc.4",
    caps: { available: 11, total: 12, missing: ["sessionRecords"] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 1, chunks: 2 },
  compilation: { vault: "fs", pages: 1, proposalsPending: 0 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 10, failed: 0 },
  lastRecall: null,
  degraded: [],
  ui: { enabled: true, reason: "" },
};

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

function HookHost(props: {
  component: ComponentType<never>;
  source: ViewOptionsSourceLike;
  extra?: Record<string, unknown>;
}) {
  const useViewOptions = <T,>(selector: (snapshot: ClientViewOptions) => T): T =>
    useSyncExternalStore(
      (onChange) => props.source.subscribe(onChange),
      () => selector(props.source.getSnapshot()),
      () => selector(props.source.getSnapshot()),
    );
  return createElement(props.component, { useViewOptions, ...props.extra } as never);
}

describe("left sidebar panel slot contract", () => {
  it("registers main + sidebar.panellist with one matching id and stable components", () => {
    const selectPanel = vi.fn();
    const host = makeSlotsHost(
      [
        "conversation.view",
        "main",
        "sidebar.panellist",
        "settings.section",
        "settings.section.icon",
      ],
      { selectPanel },
    );
    const cleanup = apply(host.ctx, {});
    expect(inject).toEqual(["slots"]);
    expect(PLUGIN_ID).toBe("dsh-anic-wiki");
    expect(host.injectCalls).toEqual([
      "conversation.view",
      "main",
      "sidebar.panellist",
      "settings.section",
      "settings.section.icon",
    ]);
    expect(host.entries.map((e) => e.slot)).toEqual([
      "conversation.view",
      "main",
      "sidebar.panellist",
      "settings.section",
      "settings.section.icon",
    ]);
    const main = host.bySlot("main")!;
    expect(main.entry).toMatchObject({ name: "main", key: PANEL_ID });
    expect(main.component).toBe(AnicWikiMainPanel);
    const injected = (
      main.entry.inject as () => {
        hooks: { viewOptions: ViewOptionsSourceLike };
        closePanel?: () => void;
      }
    )();
    expect(injected.hooks.viewOptions.getSnapshot()).toEqual({});
    expect(typeof injected.closePanel).toBe("function");
    injected.closePanel!();
    expect(selectPanel).toHaveBeenCalledWith(null);

    const row = host.bySlot("sidebar.panellist")!;
    expect(row.entry).toMatchObject({
      name: "sidebar.panellist",
      id: PANEL_ID,
      order: PANEL_ORDER,
    });
    expect((row.entry.label as () => string)()).toBe(PANEL_LABEL);
    expect(row.component).toBe(AnicWikiSidebarIcon);
    expect(row.entry).not.toHaveProperty("inject");

    const section = host.bySlot("settings.section")!;
    expect(section.entry).toMatchObject({
      name: "settings.section",
      id: SETTINGS_SECTION_ID,
      order: SETTINGS_SECTION_ORDER,
    });
    expect((section.entry.label as () => string)()).toBe(SETTINGS_SECTION_LABEL);
    expect(section.component).toBe(AnicWikiSettingsSection);
    const settingsInjected = (
      section.entry.inject as () => { hooks: { viewOptions: ViewOptionsSourceLike } }
    )();
    expect(settingsInjected.hooks.viewOptions.getSnapshot()).toEqual(
      injected.hooks.viewOptions.getSnapshot(),
    );
    const icon = host.bySlot("settings.section.icon")!;
    expect(icon.entry).toMatchObject({
      name: "settings.section.icon",
      id: SETTINGS_SECTION_ID,
    });
    expect(icon.component).toBe(AnicWikiSettingsIcon);
    expect(() => cleanup?.()).not.toThrow();
  });

  it("renders the main surface without composer overlay and wires the back action", async () => {
    const selectPanel = vi.fn();
    const host = makeSlotsHost(["conversation.view", "main", "sidebar.panellist"], { selectPanel });
    apply(host.ctx, {});
    const main = host.bySlot("main")!;
    const injected = (
      main.entry.inject as () => {
        hooks: { viewOptions: ViewOptionsSourceLike };
        closePanel: () => void;
      }
    )();
    const fetchMock = vi.fn(() => json(statusDto));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { container } = render(
        createElement(HookHost, {
          component: main.component,
          source: injected.hooks.viewOptions,
          extra: { closePanel: injected.closePanel },
        }),
      );
      expect(await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段")).toBeTruthy();
      const section = container.querySelector('[data-anic-wiki-surface="main"]');
      expect(section).toBeTruthy();
      expect(section!.hasAttribute("data-conversation-composer-overlay")).toBe(false);
      fireEvent.click(screen.getByRole("button", { name: "返回会话" }));
      expect(selectPanel).toHaveBeenCalledWith(null);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("omits the back button and closePanel when layout service is unavailable", async () => {
    const host = makeSlotsHost(["conversation.view", "main", "sidebar.panellist"]);
    apply(host.ctx, {});
    const main = host.bySlot("main")!;
    const injected = (
      main.entry.inject as () => {
        hooks: { viewOptions: ViewOptionsSourceLike };
        closePanel?: () => void;
      }
    )();
    expect(injected.closePanel).toBeUndefined();
    const fetchMock = vi.fn(() => json(statusDto));
    vi.stubGlobal("fetch", fetchMock);
    try {
      render(
        createElement(HookHost, {
          component: main.component,
          source: injected.hooks.viewOptions,
        }),
      );
      await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
      expect(screen.queryByRole("button", { name: /返回会话/ })).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("waits for main before registering the sidebar row and handles either declaration order", () => {
    const first = makeSlotsHost(["conversation.view", "sidebar.panellist"]);
    apply(first.ctx, {});
    expect(first.entries.map((e) => e.slot)).toEqual(["conversation.view"]);
    first.declare("main");
    expect(first.entries.map((e) => e.slot)).toEqual([
      "conversation.view",
      "main",
      "sidebar.panellist",
    ]);

    const second = makeSlotsHost(["conversation.view", "main"]);
    apply(second.ctx, {});
    expect(second.entries.map((e) => e.slot)).toEqual(["conversation.view", "main"]);
    second.declare("sidebar.panellist");
    expect(second.entries.map((e) => e.slot)).toEqual([
      "conversation.view",
      "main",
      "sidebar.panellist",
    ]);

    const missing = makeSlotsHost(["conversation.view", "sidebar.panellist"]);
    apply(missing.ctx, {});
    expect(missing.bySlot("sidebar.panellist")).toBeUndefined();
  });

  it("cleans up entries idempotently and keeps main if the sidebar row registration fails", () => {
    const host = makeSlotsHost(["conversation.view", "main", "sidebar.panellist"]);
    const cleanup = apply(host.ctx, {});
    const main = host.bySlot("main")!;
    const row = host.bySlot("sidebar.panellist")!;
    cleanup?.();
    cleanup?.();
    expect(main.dispose).toHaveBeenCalledTimes(1);
    expect(row.dispose).toHaveBeenCalledTimes(1);

    const failing = makeSlotsHost(["conversation.view", "main", "sidebar.panellist"]);
    const originalRegister = failing.slots.register;
    failing.slots.register = (entry, component) => {
      if (entry.name === "sidebar.panellist") throw new Error("row denied");
      return originalRegister(entry, component);
    };
    const logger = { warn: vi.fn() };
    expect(() => apply({ ...failing.ctx, logger }, {})).not.toThrow();
    expect(failing.entries.map((e) => e.slot)).toEqual(["conversation.view", "main"]);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("左侧栏入口注册失败：row denied"),
    );
  });

  it("renders a decorative inline SVG icon sized by the host slot", () => {
    const { container } = render(<AnicWikiSidebarIcon size={16} active />);
    const svg = container.querySelector("svg")!;
    expect(svg.getAttribute("width")).toBe("16");
    expect(svg.getAttribute("height")).toBe("16");
    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.getAttribute("data-anic-wiki-icon")).toBe("active");
    expect(container.querySelector("button")).toBeNull();
    expect(svg.hasAttribute("style")).toBe(false);
  });

  it("resolves layout lazily at main entry inject time", () => {
    const host = makeSlotsHost(["conversation.view", "main", "sidebar.panellist"]);
    apply(host.ctx, {});
    const main = host.bySlot("main")!;
    const selectPanel = vi.fn();
    host.ctx.get = (name: string) => (name === "layout" ? { selectPanel } : undefined);
    const injected = (
      main.entry.inject as () => {
        closePanel?: () => void;
      }
    )();
    expect(typeof injected.closePanel).toBe("function");
    injected.closePanel!();
    expect(selectPanel).toHaveBeenCalledWith(null);
  });

  it("registers cleanup through ctx.effect when the Cordis effect hook exists", () => {
    const host = makeSlotsHost(["conversation.view", "main", "sidebar.panellist"], {
      selectPanel: vi.fn(),
    });
    let effectCallback: (() => unknown) | undefined;
    const effect = vi.fn((fn: () => unknown, _label?: string) => {
      effectCallback = fn;
      return () => undefined;
    });
    host.ctx.effect = effect;
    apply(host.ctx, {});
    expect(effect).toHaveBeenCalledTimes(1);
    expect(effect.mock.calls[0]![1]).toBe("anic-wiki: client entries");
    const disposer = effectCallback!();
    expect(typeof disposer).toBe("function");
    (disposer as () => void)();
    for (const entry of host.entries) expect(entry.dispose).toHaveBeenCalledTimes(1);
    (disposer as () => void)();
    for (const entry of host.entries) expect(entry.dispose).toHaveBeenCalledTimes(1);
  });
});
