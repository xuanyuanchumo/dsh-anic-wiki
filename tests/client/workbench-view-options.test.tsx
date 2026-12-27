// @vitest-environment jsdom
/**
 * 客户端视图配置观测测试：DSH volatile config ref 解包、快照稳定性、热更新重渲染与范围校验。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { createElement, useSyncExternalStore, type ComponentType } from "react";
import { render, screen, waitFor } from "@testing-library/react";
import { apply } from "../../src/client/index";
import {
  createClientViewOptionsSource,
  defaultClientViewOptions,
  readClientViewOptions,
  validRoutePrefix,
  watchClientViewOptions,
  type ClientViewOptions,
} from "../../src/client/options";
import type { StatusDto } from "../../src/shared/dto";

interface ViewOptionsSourceLike {
  getSnapshot: () => ClientViewOptions;
  subscribe: (listener: () => void) => () => void;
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
    version: "0.3.0-rc.4",
    caps: { available: 11, total: 12, missing: ["sessionRecords"] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 1, chunks: 2 },
  compilation: { vault: "fs", pages: 1, proposalsPending: 1 },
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

function makeConfigRef<T>(initial: T) {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    subscribe: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    update: (next: T) => {
      current = next;
      for (const fn of Array.from(listeners)) fn();
    },
    listenerCount: () => listeners.size,
  };
}

describe("client view options", () => {
  it("unwraps and watches DSH synced volatile config refs", () => {
    const ui = makeConfigRef({
      routePrefix: "/api/ref",
      refreshIntervalMs: 1500,
      maxSearchResults: 4,
    });
    const config = { ui };
    expect(readClientViewOptions(config)).toEqual({
      prefix: "/api/ref",
      refreshIntervalMs: 1500,
      maxSearchResults: 4,
    });
    let changes = 0;
    const stop = watchClientViewOptions(config, () => {
      changes++;
    });
    ui.update({ routePrefix: "/api/next", refreshIntervalMs: 2000, maxSearchResults: 2 });
    expect(changes).toBe(1);
    expect(readClientViewOptions(config)).toEqual({
      prefix: "/api/next",
      refreshIntervalMs: 2000,
      maxSearchResults: 2,
    });
    stop();
    ui.update({ routePrefix: "/api/after-stop", refreshIntervalMs: 0, maxSearchResults: 1 });
    expect(changes).toBe(1);
  });

  it("publishes stable snapshots, dedupes equal values and cleans subscriptions", () => {
    const ui = makeConfigRef({
      routePrefix: "/api/a",
      refreshIntervalMs: 1000,
      maxSearchResults: 3,
    });
    const source = createClientViewOptionsSource({ ui });
    expect(ui.listenerCount()).toBe(0);
    const first = source.getSnapshot();
    expect(first).toEqual({ prefix: "/api/a", refreshIntervalMs: 1000, maxSearchResults: 3 });
    expect(source.getSnapshot()).toBe(first);

    let changes = 0;
    const off = source.subscribe(() => {
      changes++;
    });
    expect(ui.listenerCount()).toBe(1);
    ui.update({ routePrefix: "/api/a", refreshIntervalMs: 1000, maxSearchResults: 3 });
    expect(changes).toBe(0);
    expect(source.getSnapshot()).toBe(first);

    ui.update({ routePrefix: "/api/b", refreshIntervalMs: 1000, maxSearchResults: 3 });
    expect(changes).toBe(1);
    const second = source.getSnapshot();
    expect(second).not.toBe(first);
    expect(second.prefix).toBe("/api/b");

    const extra = source.subscribe(() => undefined);
    off();
    off();
    expect(ui.listenerCount()).toBe(1);
    extra();
    expect(ui.listenerCount()).toBe(0);
    source.dispose();
    let disposedNotifications = 0;
    source.subscribe(() => {
      disposedNotifications++;
    });
    ui.update({ routePrefix: "/api/c", refreshIntervalMs: 1000, maxSearchResults: 3 });
    expect(disposedNotifications).toBe(0);
  });

  it("re-renders the registered view and refetches when synced ui config updates", async () => {
    const ui = makeConfigRef({
      routePrefix: "/api/ref-a",
      refreshIntervalMs: 60_000,
      maxSearchResults: 5,
    });
    let registered: ComponentType<never> | undefined;
    let entry: Record<string, unknown> | undefined;
    const ctx = {
      slots: {
        inject: (_slot: string, factory: () => unknown) => {
          factory();
          return () => undefined;
        },
        register: (def: Record<string, unknown>, component: ComponentType<never>) => {
          if (def.name === "conversation.view") {
            entry = def;
            registered = component;
          }
          return () => undefined;
        },
      },
    };
    apply(ctx, { ui });
    const fetchMock = vi.fn((..._args: unknown[]) =>
      json({ ...statusDto, degraded: [], host: { ...statusDto.host, degraded: [] } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    try {
      const injected = (entry!.inject as () => { hooks: { viewOptions: ViewOptionsSourceLike } })();
      render(
        createElement(SlotHost, { component: registered!, source: injected.hooks.viewOptions }),
      );
      expect(await screen.findByText(/同源接口 \/api\/ref-a/)).toBeTruthy();
      expect(String(fetchMock.mock.calls[0]![0])).toContain("/api/ref-a/status");
      ui.update({ routePrefix: "/api/ref-b", refreshIntervalMs: 60_000, maxSearchResults: 5 });
      expect(await screen.findByText(/同源接口 \/api\/ref-b/)).toBeTruthy();
      await waitFor(() =>
        expect(fetchMock.mock.calls.some((c) => String(c[0]).includes("/api/ref-b/status"))).toBe(
          true,
        ),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("validates synced config against server ranges and omits unsafe values", () => {
    expect(readClientViewOptions(undefined)).toEqual({});
    expect(readClientViewOptions({ ui: { routePrefix: "/api/custom-kb/" } })).toEqual({
      prefix: "/api/custom-kb",
    });
    expect(
      readClientViewOptions({ routePrefix: "/x", refreshIntervalMs: 999999, maxSearchResults: 99 }),
    ).toEqual({ prefix: "/x" });
    expect(
      readClientViewOptions({
        ui: { routePrefix: "https://evil", refreshIntervalMs: -5, maxSearchResults: 0 },
      }),
    ).toEqual({});
    expect(readClientViewOptions({ routePrefix: "/x", refreshIntervalMs: 499 })).toEqual({
      prefix: "/x",
    });
    expect(readClientViewOptions({ routePrefix: "/x", refreshIntervalMs: 60001 })).toEqual({
      prefix: "/x",
    });
    expect(
      readClientViewOptions({
        ui: { routePrefix: "//evil/api", refreshIntervalMs: 1500.5, maxSearchResults: 3.5 },
      }),
    ).toEqual({});
    expect(validRoutePrefix("//evil")).toBeUndefined();
    expect(validRoutePrefix("/api//kb")).toBeUndefined();
    expect(readClientViewOptions({ ui: { refreshIntervalMs: 0, maxSearchResults: 10 } })).toEqual({
      refreshIntervalMs: 0,
      maxSearchResults: 10,
    });
    expect(validRoutePrefix("api/nope")).toBeUndefined();
    expect(validRoutePrefix("/api/../evil")).toBeUndefined();
    expect(defaultClientViewOptions().maxSearchResults).toBe(10);
    expect(Object.isFrozen(createClientViewOptionsSource({}).getSnapshot())).toBe(true);
  });
});
