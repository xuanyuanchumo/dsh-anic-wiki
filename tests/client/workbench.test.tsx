// @vitest-environment jsdom
/**
 * React 只读工作台测试：加载/状态/降级/错误/检索/空态/只读按钮约束，以及 Cordis apply 注册契约。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { createElement, useSyncExternalStore, type ComponentType } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import {
  activate,
  AnicWikiSettingsSection,
  AnicWikiSlotView,
  apply,
  deactivate,
  inject,
  isActivated,
  readClientViewOptions,
  VIEW_ID,
  VIEW_ORDER,
  VIEW_TITLE,
} from "../../src/client/index";
import type { ClientViewOptions } from "../../src/client/options";
import type { StatusDto } from "../../src/shared/dto";

interface ViewOptionsSourceLike {
  getSnapshot: () => ClientViewOptions;
  subscribe: (listener: () => void) => () => void;
}

interface ViewInjectLike {
  hooks: { viewOptions: ViewOptionsSourceLike };
}

function injectedOf(entry: Record<string, unknown>): ViewInjectLike {
  expect(typeof entry.inject).toBe("function");
  return (entry.inject as () => ViewInjectLike)();
}

function SlotHost({
  component,
  source,
}: {
  component: ComponentType<never>;
  source: ViewOptionsSourceLike;
}) {
  const useViewOptions = <T,>(selector: (snapshot: ClientViewOptions) => T): T =>
    useSyncExternalStore(
      (onChange) => source.subscribe(onChange),
      () => selector(source.getSnapshot()),
      () => selector(source.getSnapshot()),
    );
  return createElement(component, { useViewOptions } as never);
}

const statusDto: StatusDto = {
  version: "0.1.0",
  host: {
    version: "0.3.0",
    caps: { available: 8, total: 10, missing: ["approval", "jobs"] },
    degraded: ["sqlite"],
  },
  evidence: { backend: "memory", documents: 2, chunks: 5 },
  compilation: { vault: "fs", pages: 3, proposalsPending: 1 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 10, failed: 0 },
  lastRecall: null,
  degraded: ["sqlite"],
  ui: { enabled: true, reason: "" },
};

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

describe("Workbench", () => {
  it("renders status, degraded banner and only read-only buttons", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/recall")) return json({ items: [] });
      if (url.includes("/proposals")) return json({ items: [], truncated: false, degraded: [] });
      return json({ items: [], truncated: false, degradedReasons: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    expect(screen.getByText("加载状态中…")).toBeTruthy();
    expect(await screen.findByText("memory · 2 文档 / 5 片段")).toBeTruthy();
    expect(screen.getByText("降级状态：sqlite")).toBeTruthy();
    expect(screen.getByText("8/10（缺 approval,jobs）")).toBeTruthy();
    expect(screen.getByText("10 已注册")).toBeTruthy();
    expect(screen.getByText("宿主 0.3.0")).toBeTruthy();
    expect(screen.getByText("宿主降级：sqlite")).toBeTruthy();
    const buttonLabels = screen.getAllByRole("button").map((b) => b.textContent ?? "");
    expect(buttonLabels).toEqual([
      "刷新",
      "查看知识库",
      "在检索中筛选",
      "查看知识库",
      "在检索中筛选",
      "查看知识库",
      "在检索中筛选",
    ]);
    const tabLabels = screen.getAllByRole("tab").map((b) => b.textContent ?? "");
    expect(tabLabels).toEqual(["状态", "健康", "知识库", "检索", "召回", "提案", "编译", "设置"]);
  });

  it("shows structured error code and fix on 503 without stack", async () => {
    const fetcher = vi.fn(() => json({ error: "unavailable" }, 503));
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    expect(await screen.findByText("错误 AW_STORE_UNAVAILABLE")).toBeTruthy();
    expect(screen.getByText("建议：查看 awiki_status 的 degraded 与宿主日志")).toBeTruthy();
  });

  it("supports empty search and search results on the read-only API", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/search")) {
        if (url.includes("q=none"))
          return json({ items: [], truncated: false, degradedReasons: [] });
        return json({
          items: [
            {
              docId: "ab12cd34ef56ab78",
              chunkId: 2,
              headingPath: "知识图谱 > 预算",
              snippet: "注入预算上限为 1200 token",
              score: 0.82,
              offsets: { start: 10, end: 40 },
            },
          ],
          truncated: false,
          degradedReasons: ["vector"],
        });
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("memory · 2 文档 / 5 片段");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    const input = screen.getByLabelText("检索证据");
    fireEvent.change(input, { target: { value: "none" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    expect(await screen.findByText("没有匹配的证据片段。")).toBeTruthy();

    fireEvent.change(input, { target: { value: "知识 预算" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    const ref = await screen.findByText("[kb:ab12cd34ef56ab78#2]");
    const item = ref.closest("li")!;
    expect(item.textContent).toContain("注入预算上限为 1200 token");
    expect(Array.from(item.querySelectorAll("mark"), (m) => m.textContent)).toEqual(["预算"]);
    expect(screen.getByText("降级原因：vector")).toBeTruthy();
    expect(screen.getByText("返回 1 条结果")).toBeTruthy();
  });

  it("renders empty recall and proposal panels", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/recall")) return json({ items: [] });
      if (url.includes("/proposals")) return json({ items: [], truncated: false, degraded: [] });
      return json({ items: [], truncated: false, degradedReasons: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("memory · 2 文档 / 5 片段");
    fireEvent.click(screen.getByRole("tab", { name: "召回" }));
    expect(await screen.findByText("暂无召回记录。")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "提案" }));
    expect(await screen.findByText("暂无提案。")).toBeTruthy();
  });
});

describe("client Cordis plugin contract", () => {
  it("exports inject=['slots'] and registers stable view with entry inject hooks", () => {
    const dispose = vi.fn();
    const register = vi.fn((_entry: Record<string, unknown>, _component: unknown) => dispose);
    const slotsInject = vi.fn((_slot: string, factory: () => unknown) => {
      factory();
      return dispose;
    });
    const ctx = { slots: { inject: slotsInject, register } };
    const returned = apply(ctx, {
      ui: { routePrefix: "/api/custom-kb", refreshIntervalMs: 0, maxSearchResults: 3 },
    });
    expect(inject).toEqual(["slots"]);
    expect(slotsInject).toHaveBeenCalledTimes(5);
    expect(slotsInject.mock.calls.map((c) => c[0])).toEqual([
      "conversation.view",
      "main",
      "sidebar.panellist",
      "settings.section",
      "settings.section.icon",
    ]);
    expect(register).toHaveBeenCalledTimes(5);
    const settingsEntry = register.mock.calls.find(
      (c) => (c[0] as Record<string, unknown>).name === "settings.section",
    )![0] as Record<string, unknown>;
    expect(settingsEntry).toMatchObject({ name: "settings.section", id: "anic-wiki" });
    const settingsComponent = register.mock.calls.find(
      (c) => (c[0] as Record<string, unknown>).name === "settings.section",
    )![1];
    expect(settingsComponent).toBe(AnicWikiSettingsSection);
    const settingsIconEntry = register.mock.calls.find(
      (c) => (c[0] as Record<string, unknown>).name === "settings.section.icon",
    )![0] as Record<string, unknown>;
    expect(settingsIconEntry).toMatchObject({ name: "settings.section.icon", id: "anic-wiki" });
    const viewCall = register.mock.calls.find(
      (c) => (c[0] as Record<string, unknown>).name === "conversation.view",
    )!;
    const [entry, component] = viewCall;
    expect(entry).toMatchObject({ name: "conversation.view", id: VIEW_ID, order: VIEW_ORDER });
    expect(typeof entry.label).toBe("function");
    expect((entry.label as () => string)()).toBe(VIEW_TITLE);
    expect(component).toBe(AnicWikiSlotView);
    const injected = injectedOf(entry as Record<string, unknown>);
    const second = injectedOf(entry as Record<string, unknown>);
    expect(second.hooks.viewOptions).toBe(injected.hooks.viewOptions);
    expect(injected.hooks.viewOptions.getSnapshot()).toEqual({
      prefix: "/api/custom-kb",
      refreshIntervalMs: 0,
      maxSearchResults: 3,
    });
    expect(typeof returned).toBe("function");
    returned!();
    expect(dispose).toHaveBeenCalled();
    const afterDispose = injected.hooks.viewOptions.subscribe(() => undefined);
    expect(typeof afterDispose).toBe("function");
    expect(() => afterDispose()).not.toThrow();
    expect(readClientViewOptions({ ui: { routePrefix: "/api/custom-kb" } })).toEqual({
      prefix: "/api/custom-kb",
    });
  });

  it("renders the registered view with config-driven prefix through injected selector hook", async () => {
    const dispose = vi.fn();
    let registered: ComponentType<never> | undefined;
    let entry: Record<string, unknown> | undefined;
    const ctx = {
      slots: {
        inject: (_slot: string, factory: () => unknown) => {
          factory();
          return dispose;
        },
        register: (def: Record<string, unknown>, component: ComponentType<never>) => {
          if (def.name === "conversation.view") {
            entry = def;
            registered = component;
          }
          return dispose;
        },
      },
    };
    apply(ctx, { ui: { routePrefix: "/api/custom-kb", refreshIntervalMs: 0 } });
    const fetchMock = vi.fn((..._args: unknown[]) =>
      json({
        ...statusDto,
        degraded: [],
        host: { ...statusDto.host, degraded: [] },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const source = injectedOf(entry!).hooks.viewOptions;
      render(createElement(SlotHost, { component: registered!, source }));
      expect(await screen.findByText(/同源接口 \/api\/custom-kb/)).toBeTruthy();
      expect(fetchMock.mock.calls[0]![0]).toContain("/api/custom-kb/status");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("falls back to legacy activate/deactivate for non-DSH hosts", () => {
    const dispose = vi.fn();
    const register = vi.fn((_def: Record<string, unknown>) => dispose);
    const ctx = { get: (name: string) => (name === "uiSlots" ? { register } : undefined) };
    const res = activate(ctx);
    expect(res.ok).toBe(true);
    expect(isActivated()).toBe(true);
    expect(register).toHaveBeenCalledTimes(1);
    const def = register.mock.calls[0]![0]!;
    expect(def.id).toBe(VIEW_ID);
    expect(def.title).toBe(VIEW_TITLE);
    expect(typeof def.component).toBe("function");
    deactivate();
    expect(dispose).toHaveBeenCalledTimes(1);
    expect(isActivated()).toBe(false);
    expect(activate({}).ok).toBe(false);
  });
});
