/**
 * 热重载与完整生命周期集成测试：apply → dispose → 同 ctx 再次 apply、draining 拒绝新调用、
 * 取消信号转发到宿主 web.fetch、卸载中 pre-step 透传、装配失败回滚。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { apply } from "../../src/index";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import type { ToolDefinition } from "../../src/tools/types";
import type { IncomingMessage, ServerResponse } from "node:http";

const tempDirs: string[] = [];
const cleanups: Array<() => Promise<void>> = [];
const handles: RuntimeHandle[] = [];
const envRestores: Array<() => void> = [];

/** apply() 读取 process.env；测试内临时指向隔离目录并在 afterEach 恢复。 */
function useTempEnv(dir: string): void {
  const prevHome = process.env.ANIC_WIKI_HOME;
  const prevDsh = process.env.DSH_HOME;
  process.env.ANIC_WIKI_HOME = path.join(dir, "home");
  process.env.DSH_HOME = path.join(dir, "dsh");
  envRestores.push(() => {
    if (prevHome === undefined) delete process.env.ANIC_WIKI_HOME;
    else process.env.ANIC_WIKI_HOME = prevHome;
    if (prevDsh === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = prevDsh;
  });
}

async function makeTemp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-hot-"));
  tempDirs.push(dir);
  return dir;
}

const sampleDoc = [
  "# 知识图谱设计",
  "",
  "## 架构",
  "",
  "知识库使用证据检索与 Wiki 编译双平面架构。原文出处可以通过证据检索查询，并保留片段偏移。",
  "",
  "## 预算",
  "",
  "注入预算上限为 1200 token，证据优先，剩余额度让渡给 Wiki 页面。",
  "",
  "## 热更新",
  "",
  "hot reload persistence evidence survives plugin disposal and re-apply.",
].join("\n");

function makeHarness() {
  const state = {
    tools: new Map<string, ToolDefinition>(),
    commands: new Map<string, unknown>(),
    listeners: new Map<string, Set<(...args: any[]) => unknown>>(),
    routes: new Map<string, (req: IncomingMessage, res: ServerResponse) => Promise<void>>(),
    prompts: new Map<string, () => string>(),
    settingsConfigured: 0,
    settingsDisposed: 0,
    toolRegisters: 0,
    warnings: [] as string[],
    errors: [] as string[],
    webFetch: null as ((request: { url: string }, signal?: AbortSignal) => Promise<unknown>) | null,
  };
  const services: Record<string, unknown> = {
    tools: {
      register: (tool: ToolDefinition) => {
        state.toolRegisters += 1;
        state.tools.set(tool.name, tool);
        let active = true;
        return () => {
          if (!active) return;
          active = false;
          if (state.tools.get(tool.name) === tool) state.tools.delete(tool.name);
        };
      },
    },
    commands: {
      register: (cmd: { name: string }) => {
        state.commands.set(cmd.name, cmd);
        return () => state.commands.delete(cmd.name);
      },
    },
    settings: {
      configure: () => {
        state.settingsConfigured += 1;
        let disposed = false;
        return () => {
          if (disposed) return;
          disposed = true;
          state.settingsDisposed += 1;
        };
      },
    },
    systemPrompt: {
      context: (def: { name: string; text: string | (() => string) }) => {
        const fn = typeof def.text === "function" ? def.text : () => def.text as string;
        state.prompts.set(def.name, fn);
        return () => {
          if (state.prompts.get(def.name) === fn) state.prompts.delete(def.name);
        };
      },
    },
    webServer: {
      register: (route: {
        path: string;
        handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
      }) => {
        state.routes.set(route.path, route.handler);
        return () => {
          if (state.routes.get(route.path) === route.handler) state.routes.delete(route.path);
        };
      },
    },
    web: {
      fetch: (request: { url: string }, signal?: AbortSignal) => {
        if (state.webFetch) return state.webFetch(request, signal);
        return Promise.resolve({ ok: false, reason: "web fetch disabled in test" });
      },
    },
  };
  const ctx = {
    logger: () => ({
      info: () => undefined,
      warn: (message: string) => state.warnings.push(message),
      error: (message: string) => state.errors.push(message),
    }),
    get: (name: string) => services[name],
    on: (event: string, handler: (...args: any[]) => unknown) => {
      const set = state.listeners.get(event) ?? new Set();
      set.add(handler);
      state.listeners.set(event, set);
      return () => {
        set.delete(handler);
        if (set.size === 0) state.listeners.delete(event);
      };
    },
    effect: (fn: () => unknown) => fn(),
  };
  return { ctx, state };
}

const quietConfig = { observability: { enabled: false }, ui: { enabled: false } };

afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn().catch(() => undefined);
  for (const h of handles.splice(0)) await h.dispose().catch(() => undefined);
  for (const restore of envRestores.splice(0)) restore();
  for (const dir of tempDirs.splice(0))
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

describe("hot reload and lifecycle integration", () => {
  it("re-applies on the same ctx without duplicates, keeps data, and stale cleanup is harmless", async () => {
    const dir = await makeTemp();
    useTempEnv(dir);
    const { ctx, state } = makeHarness();
    const first = await apply(ctx, quietConfig);
    expect(typeof first).toBe("function");
    cleanups.push(first!);
    expect(state.tools.size).toBe(10);
    expect(state.toolRegisters).toBe(10);
    expect(state.commands.size).toBeGreaterThan(0);
    expect(state.listeners.get("agent/pre-step")?.size).toBe(1);
    expect(state.listeners.get("session/event")?.size).toBe(1);
    expect(state.prompts.size).toBe(1);
    expect(state.routes.size).toBe(1);
    expect(state.settingsConfigured).toBe(1);

    const sample = path.join(dir, "home", "note.md");
    await fs.writeFile(sample, sampleDoc, "utf8");
    const imported = await state.tools.get("awiki_import")!.execute({ path: sample }, {});
    expect(imported.ok).toBe(true);

    const p1 = first!();
    const p2 = first!();
    expect(p1).toBe(p2);
    await p1;
    expect(state.tools.size).toBe(0);
    expect(state.commands.size).toBe(0);
    expect(state.listeners.size).toBe(0);
    expect(state.prompts.size).toBe(0);
    expect(state.routes.size).toBe(0);
    expect(state.settingsDisposed).toBe(1);

    const second = await apply(ctx, quietConfig);
    expect(typeof second).toBe("function");
    cleanups.push(second!);
    expect(state.tools.size).toBe(10);
    expect(state.toolRegisters).toBe(20);
    expect(state.settingsConfigured).toBe(2);
    // 旧清理函数已兑现，再次调用不得影响新实例注册
    await first!();
    expect(state.tools.size).toBe(10);
    expect(state.listeners.get("agent/pre-step")?.size).toBe(1);
    expect(state.routes.size).toBe(1);
    expect(state.settingsDisposed).toBe(1);

    const search = await state.tools
      .get("awiki_search")!
      .execute({ query: "hot reload persistence" }, {});
    expect(search.ok).toBe(true);
    expect(search.text).toContain("hot reload persistence");
    await second!();
    expect(state.tools.size).toBe(0);
    expect(state.settingsDisposed).toBe(2);
  });

  it("rejects new calls while draining and aborts in-flight host signals", async () => {
    const dir = await makeTemp();
    useTempEnv(dir);
    const { ctx, state } = makeHarness();
    let fetchStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      fetchStarted = resolve;
    });
    let seenSignal: AbortSignal | undefined;
    state.webFetch = (_request, signal) => {
      seenSignal = signal;
      fetchStarted();
      return new Promise((_resolve, reject) => {
        if (!signal) {
          reject(new Error("missing abort signal"));
          return;
        }
        if (signal.aborted) {
          reject(new Error("aborted"));
          return;
        }
        signal.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    };
    const cleanup = await apply(ctx, quietConfig);
    expect(typeof cleanup).toBe("function");
    cleanups.push(cleanup!);
    const searchTool = state.tools.get("awiki_search")!;
    const importTool = state.tools.get("awiki_import")!;

    const hostAbort = new AbortController();
    hostAbort.abort();
    const cancelled = await searchTool.execute({ query: "x" }, { signal: hostAbort.signal });
    expect(cancelled.ok).toBe(false);
    expect(cancelled.code).toBe("AW_DEGRADED");
    expect(cancelled.degraded).toBe(false);
    expect(cancelled.text).toContain("宿主中止信号");

    const inflight = importTool.execute({ url: "https://example.com/hot-reload" }, {});
    await started;
    const disposing = cleanup!();
    const rejected = await searchTool.execute({ query: "x" }, {});
    expect(rejected.ok).toBe(false);
    expect(rejected.code).toBe("AW_DEGRADED");
    expect(rejected.degraded).toBe(true);
    expect(rejected.text).toContain("正在卸载或热重载");
    expect(seenSignal?.aborted).toBe(true);
    const result = await inflight;
    expect(result.ok).toBe(false);
    expect(result.code).toBe("AW_DEGRADED");
    expect(result.degraded).toBe(true);
    await disposing;
    expect(state.tools.size).toBe(0);
    expect(state.listeners.size).toBe(0);
    expect(state.routes.size).toBe(0);
  });

  it("passes through pre-step decision after disposal starts and empties snapshot", async () => {
    const dir = await makeTemp();
    useTempEnv(dir);
    const { ctx, state } = makeHarness();
    const cleanup = await apply(ctx, quietConfig);
    cleanups.push(cleanup!);
    const sample = path.join(dir, "home", "note.md");
    await fs.writeFile(sample, sampleDoc, "utf8");
    const imported = await state.tools.get("awiki_import")!.execute({ path: sample }, {});
    expect(imported.ok).toBe(true);
    const preStep = [...(state.listeners.get("agent/pre-step") ?? [])][0]!;
    const prompt = state.prompts.get("anic-wiki-kb-digest")!;
    expect(prompt()).toContain("<anic-wiki-snapshot");

    let resolveNext!: (value: unknown) => void;
    const nextPromise = new Promise((resolve) => {
      resolveNext = resolve;
    });
    const userMsg = { role: "user", content: "原文 出处 证据检索 的预算是什么？" };
    const decision = { kind: "enter", messages: [userMsg] };
    const step = preStep(
      { sessionId: "sess-hot", turn: 1, step: 0, messages: [userMsg] },
      () => nextPromise,
    );
    const disposing = cleanup!();
    // 等待逆序 disposer 摘除监听并进入 session.dispose()（等待在途 pre-step）
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(state.listeners.has("agent/pre-step")).toBe(false);
    resolveNext(decision);
    const result = (await step) as { kind: string; messages: unknown[] };
    expect(result).toBe(decision);
    expect(result.messages).toHaveLength(1);
    await disposing;
    expect(prompt()).toBe("");
    expect(state.listeners.size).toBe(0);
  });

  it("rolls back opened runtime resources when initialization throws", async () => {
    const dir = await makeTemp();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    const { ctx, state } = makeHarness();
    let calls = 0;
    await expect(
      createRuntime(ctx, quietConfig, {
        env,
        cwd: dir,
        now: () => {
          calls += 1;
          if (calls >= 2) throw new Error("clock failure");
          return new Date("2026-12-21T00:00:00.000Z");
        },
      }),
    ).rejects.toThrow("clock failure");
    expect(state.tools.size).toBe(0);
    expect(state.settingsConfigured).toBe(0);
    await fs.rm(path.join(dir, "home"), { recursive: true, force: true });
    expect(
      await fs
        .stat(path.join(dir, "home"))
        .then(() => true)
        .catch(() => false),
    ).toBe(false);
  });
});
