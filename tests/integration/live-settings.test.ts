/**
 * DSH 0.3.0-rc.4 volatile 配置与设置页契约集成测试（FR-22、OBS-04、UC-12）。
 * 用真实 Schemastery Config 解析结果驱动运行期，模拟宿主设置页写入 volatile 引用。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Config } from "../../src/config";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import { runGit } from "../../src/adapters/git-cli";

const tempDirs: string[] = [];
const handles: RuntimeHandle[] = [];

type Box<T> = { get(): T } & Record<symbol, ((value: T) => void) | undefined>;

function realConfig(): Record<string, any> {
  return (Config as (input?: unknown) => Record<string, any>)(undefined);
}

function writeBox<T>(box: Box<T>, value: T): void {
  const sym = Object.getOwnPropertySymbols(box).find((s) => String(s).includes("volatile.write"));
  const fn = sym ? box[sym] : undefined;
  if (!fn) throw new Error("missing volatile writer");
  fn(value);
}

async function makeTemp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-live-"));
  tempDirs.push(dir);
  return dir;
}

function tempEnv(dir: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    ANIC_WIKI_HOME: path.join(dir, "home"),
    DSH_HOME: path.join(dir, "dsh"),
  };
}

function makeCtx() {
  const routes: Array<{
    path: string;
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  }> = [];
  let settingsArgs: unknown[] | undefined;
  let disposed = false;
  const listeners = new Map<string, Set<(...args: any[]) => unknown>>();
  const services: Record<string, unknown> = {
    tools: { register: () => () => undefined },
    commands: { register: () => () => undefined },
    webServer: {
      register: (route: (typeof routes)[number]) => {
        routes.push(route);
        return () => {
          const i = routes.indexOf(route);
          if (i >= 0) routes.splice(i, 1);
        };
      },
    },
    settings: {
      configure: (...args: unknown[]) => {
        settingsArgs = args;
        return () => {
          disposed = true;
        };
      },
      // 宿主真实 SettingsService 同时提供 describe/update；能力探测按实际读路径判定，
      // 故 fake 必须与真实形状一致，否则会被正确判为 settings 能力不足。
      describe: () => ({ descriptors: [] }),
      update: async () => undefined,
    },
    agentDefaultModel: {
      currentSelection: () => undefined,
      saveSelection: async () => undefined,
    },
    approval: { request: async () => "approved" },
    systemPrompt: { context: () => () => undefined },
  };
  const ctx = {
    logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }),
    get: (name: string) => services[name],
    on: (event: string, handler: (...args: any[]) => unknown) => {
      const set = listeners.get(event) ?? new Set();
      set.add(handler);
      listeners.set(event, set);
      return () => set.delete(handler);
    },
    effect: (fn: () => unknown) => fn(),
  };
  const emit = (event: string): void => {
    for (const handler of listeners.get(event) ?? []) handler();
  };
  return { ctx, routes, emit, settings: () => ({ args: settingsArgs, disposed }) };
}

async function invoke(route: { handler: Function }, url: string) {
  const req = {
    method: "GET",
    url,
    headers: { host: "localhost:3080" },
  } as unknown as IncomingMessage;
  let status = 0;
  let body = "";
  const res = {
    statusCode: 0,
    setHeader: () => undefined,
    end: (chunk?: string) => {
      status = res.statusCode;
      body = chunk ?? "";
    },
  } as unknown as ServerResponse;
  await route.handler(req, res);
  return { status, body };
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.stat(p);
    return true;
  } catch {
    return false;
  }
}

async function waitFor(cond: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 80; i++) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 40));
  }
  throw new Error("waitFor timeout");
}

afterEach(async () => {
  for (const h of handles.splice(0)) await h.dispose().catch(() => undefined);
  for (const d of tempDirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

describe("DSH volatile settings integration", () => {
  it("registers the settings page and keeps DSH Config defaults degradation-free", async () => {
    const dir = await makeTemp();
    const raw = realConfig();
    const { ctx, settings } = makeCtx();
    const handle = await createRuntime(ctx, raw, {
      env: tempEnv(dir),
      cwd: dir,
      idSeed: "settings-live",
    });
    handles.push(handle);
    expect(settings().args).toEqual([{ auto: true }]);
    const dto = await handle.runtime.status();
    expect(dto.degraded.filter((d) => d.startsWith("config:") || d === "settings")).toEqual([]);
    expect(dto.host.caps.missing).not.toContain("settings");
    expect(handle.config.evidence.maxSourceBytes).toBeGreaterThanOrEqual(1024);
    expect(handle.config.compat.legacyToolNames).toBe(false);
  });

  it("turns observability off and back on live with directory cleanup", async () => {
    const dir = await makeTemp();
    const raw = realConfig();
    const { ctx } = makeCtx();
    const handle = await createRuntime(ctx, raw, {
      env: tempEnv(dir),
      cwd: dir,
      idSeed: "obs-live",
    });
    handles.push(handle);
    const obsDir = handle.paths.observabilityDir;
    const event = { ts: "2026-12-18T08:00:00.000Z", type: "inject" } as never;
    handle.runtime.emit(event);
    await waitFor(() => exists(path.join(obsDir, "stats.json")));
    const box = raw.observability.enabled as Box<boolean>;
    writeBox(box, false);
    handle.runtime.emit(event);
    await waitFor(async () => !(await exists(obsDir)));
    expect((await handle.runtime.status()).observability.enabled).toBe(false);
    writeBox(box, true);
    handle.runtime.emit(event);
    await waitFor(() => exists(path.join(obsDir, "stats.json")));
    const dto = await handle.runtime.status();
    expect(dto.observability.enabled).toBe(true);
    expect(dto.degraded.filter((d) => d.startsWith("config:"))).toEqual([]);
  });

  it("hot-applies git remote/commitStrategy and flags structural storage changes for reload", async () => {
    const dir = await makeTemp();
    const raw = realConfig();
    const storageBox = raw.storage as Box<Record<string, any>>;
    const initial = storageBox.get();
    writeBox(storageBox, {
      ...initial,
      mode: "git",
      git: {
        ...initial.git,
        localDir: "knowledge",
        branch: "main",
        commitStrategy: "manual",
      },
    });
    const { ctx } = makeCtx();
    const handle = await createRuntime(ctx, raw, {
      env: tempEnv(dir),
      cwd: dir,
      idSeed: "storage-live",
    });
    handles.push(handle);
    const storage = handle.runtime.storage;
    const before = await storage.status();
    expect(before.mode).toBe("git");
    expect(before.git?.initialized).toBe(true);
    expect(before.git?.remoteEnabled).toBe(false);
    expect(before.remote).toEqual({
      enabled: false,
      urlConfigured: false,
      syncMode: "manual",
      active: false,
    });
    expect(before.restartRequired).toBeUndefined();

    const current = storageBox.get();
    writeBox(storageBox, {
      ...current,
      git: {
        ...current.git,
        remote: {
          enabled: true,
          url: "https://github.com/owner/repo.git",
          syncMode: "manual",
          retry: { max: 4, backoffMs: 800 },
        },
      },
    });
    const hotRemote = await storage.status();
    expect(hotRemote.git?.remoteEnabled).toBe(true);
    expect(hotRemote.remote).toEqual({
      enabled: true,
      urlConfigured: true,
      syncMode: "manual",
      active: true,
    });
    expect(hotRemote.restartRequired).toBeUndefined();

    const live = storageBox.get();
    writeBox(storageBox, { ...live, git: { ...live.git, branch: "feature/dev" } });
    const branchChanged = await storage.status();
    expect(branchChanged.restartRequired).toEqual(["storage.git.branch"]);
    expect(branchChanged.git?.branch).toBe("main");

    const branchLive = storageBox.get();
    writeBox(storageBox, { ...branchLive, mode: "local" });
    const modeChanged = await storage.status();
    expect(modeChanged.mode).toBe("git");
    expect(modeChanged.restartRequired).toEqual(["storage.mode", "storage.git.branch"]);

    const backToBoot = storageBox.get();
    writeBox(storageBox, {
      ...backToBoot,
      mode: "git",
      git: { ...backToBoot.git, branch: "main" },
    });
    expect((await storage.status()).restartRequired).toBeUndefined();

    // 提交策略热更新：manual 不自动提交，切到 onApproval 后审批回调即时提交
    const vaultFile = path.join(dir, "knowledge", "vault", "general", "concept", "live.md");
    await fs.mkdir(path.dirname(vaultFile), { recursive: true });
    await fs.writeFile(vaultFile, "# live\n\nhot commit strategy\n", "utf8");
    const proposal = {
      targetPageId: "general/concept/live",
      patch: { operation: "create" },
    } as never;
    await storage.onProposalCommitted(proposal);
    const logBefore = await runGit(["log", "--oneline"], { cwd: path.join(dir, "knowledge") });
    expect(logBefore.stdout).not.toContain("anic-wiki: create general/concept/live");

    const manualLive = storageBox.get();
    writeBox(storageBox, {
      ...manualLive,
      git: { ...manualLive.git, commitStrategy: "onApproval" },
    });
    await storage.onProposalCommitted(proposal);
    const logAfter = await runGit(["log", "--oneline"], { cwd: path.join(dir, "knowledge") });
    expect(logAfter.stdout).toContain("anic-wiki: create general/concept/live");
  }, 60_000);

  it("gates the read-only UI route live via ui.enabled and re-mounts on prefix change", async () => {
    const dir = await makeTemp();
    const raw = realConfig();
    const uiBox = raw.ui as Box<Record<string, any>>;
    expect(typeof uiBox.get).toBe("function");
    writeBox(uiBox, { ...uiBox.get(), enabled: false });
    const { ctx, routes, emit } = makeCtx();
    const handle = await createRuntime(ctx, raw, {
      env: tempEnv(dir),
      cwd: dir,
      idSeed: "ui-live",
    });
    handles.push(handle);
    expect(routes).toHaveLength(1);
    expect((await invoke(routes[0]!, "/api/anic-wiki/status")).status).toBe(404);
    let dto = await handle.runtime.status();
    expect(dto.ui).toEqual({ enabled: false, reason: "config:ui.enabled=false" });
    writeBox(uiBox, { ...uiBox.get(), enabled: true });
    emit("loader/volatile-update");
    const res = await invoke(routes[0]!, "/api/anic-wiki/status");
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body).version).toBe("0.11.0");
    dto = await handle.runtime.status();
    expect(dto.ui).toEqual({ enabled: true, reason: "" });

    writeBox(uiBox, { ...uiBox.get(), routePrefix: "/api/custom-live" });
    emit("loader/volatile-update");
    expect(routes).toHaveLength(1);
    expect(routes[0]!.path).toBe("/api/custom-live");
    expect((await invoke(routes[0]!, "/api/custom-live/status")).status).toBe(200);
  });
});
