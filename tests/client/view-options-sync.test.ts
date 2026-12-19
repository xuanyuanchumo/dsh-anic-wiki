/**
 * 客户端配置源回归：匹配 DSH 真实 SyncedConfigActivation Proxy 形态（任意字符串属性按需创建字段引用），
 * 并覆盖外层 volatile 引用内嵌 ui 引用的订阅链。
 */
import { describe, expect, it } from "vite-plus/test";
import {
  createClientViewOptionsSource,
  readClientViewOptions,
  watchClientViewOptions,
  type ClientViewOptions,
} from "../../src/client/options";

interface TestRef {
  get: () => unknown;
  subscribe: (fn: () => void) => () => void;
}

function makeSyncedActivation(initial: Record<string, unknown>) {
  let values = initial;
  const refs = new Map<string, TestRef>();
  const listeners = new Map<string, Set<() => void>>();
  const created: string[] = [];
  const makeRef = (field: string): TestRef => {
    const existing = refs.get(field);
    if (existing) return existing;
    created.push(field);
    const ref: TestRef = Object.freeze({
      get: () => values[field],
      subscribe: (fn: () => void) => {
        const set = listeners.get(field) ?? new Set<() => void>();
        listeners.set(field, set);
        set.add(fn);
        return () => set.delete(fn);
      },
    });
    refs.set(field, ref);
    return ref;
  };
  const proxy = new Proxy(
    {},
    {
      get: (_target, prop) => (typeof prop === "string" ? makeRef(prop) : undefined),
      has: (_target, prop) => typeof prop === "string" && Object.hasOwn(values, prop),
      ownKeys: () => Object.keys(values),
      getOwnPropertyDescriptor: (_target, prop) =>
        typeof prop === "string" && Object.hasOwn(values, prop)
          ? { configurable: true, enumerable: true, value: makeRef(prop) }
          : undefined,
    },
  );
  return {
    proxy,
    created,
    update(next: Record<string, unknown>) {
      values = next;
      for (const field of Object.keys(next)) {
        for (const fn of Array.from(listeners.get(field) ?? [])) fn();
      }
    },
  };
}

describe("DSH synced config proxy compatibility", () => {
  it("reads ui refs without creating phantom get/subscribe field refs and receives updates", () => {
    const activation = makeSyncedActivation({
      ui: { routePrefix: "/api/dsh", refreshIntervalMs: 1500, maxSearchResults: 4 },
    });
    expect(readClientViewOptions(activation.proxy)).toEqual({
      prefix: "/api/dsh",
      refreshIntervalMs: 1500,
      maxSearchResults: 4,
    });
    expect(activation.created).toEqual(["ui"]);

    let changes = 0;
    const stop = watchClientViewOptions(activation.proxy, () => {
      changes += 1;
    });
    expect(activation.created).toEqual(["ui"]);
    activation.update({
      ui: { routePrefix: "/api/next", refreshIntervalMs: 0, maxSearchResults: 10 },
    });
    expect(changes).toBe(1);
    expect(readClientViewOptions(activation.proxy)).toEqual({
      prefix: "/api/next",
      refreshIntervalMs: 0,
      maxSearchResults: 10,
    });
    stop();
    activation.update({ ui: { routePrefix: "/api/stopped" } });
    expect(changes).toBe(1);
  });

  it("subscribes to a nested ui ref reached through an outer volatile ref", () => {
    let uiValue = { routePrefix: "/api/a", refreshIntervalMs: 1000, maxSearchResults: 3 };
    const uiListeners = new Set<() => void>();
    const inner: TestRef = {
      get: () => uiValue,
      subscribe: (fn) => {
        uiListeners.add(fn);
        return () => uiListeners.delete(fn);
      },
    };
    const outerValue = { ui: inner };
    const outer: TestRef = {
      get: () => outerValue,
      subscribe: () => () => undefined,
    };
    const source = createClientViewOptionsSource(outer);
    expect(source.getSnapshot()).toEqual({
      prefix: "/api/a",
      refreshIntervalMs: 1000,
      maxSearchResults: 3,
    });
    const observed: ClientViewOptions[] = [];
    const off = source.subscribe(() => observed.push(source.getSnapshot()));
    uiValue = { routePrefix: "/api/b", refreshIntervalMs: 0, maxSearchResults: 10 };
    for (const fn of Array.from(uiListeners)) fn();
    expect(observed).toEqual([{ prefix: "/api/b", refreshIntervalMs: 0, maxSearchResults: 10 }]);
    expect(source.getSnapshot()).toEqual(observed[0]);
    off();
    expect(uiListeners.size).toBe(0);
  });
});
