/**
 * FR-24 / 队列 worker 集成测试：
 * - >2 MiB 导入走 ctx.jobs.start，绑定 owner/toolCall，返回 jobId，完成结果写入索引；
 * - /awiki-reindex 在 jobs 可用时转后台任务；
 * - jobs 缺失时同步执行并标 degraded:jobs；
 * - session/event 入队后由独立 worker（jobs 或 fallback）处理并生成提案。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import type { ToolDefinition } from "../../src/tools/types";
import type { ToolEnvelope } from "../../src/contracts/errors";

const tempDirs: string[] = [];
const handles: RuntimeHandle[] = [];

async function makeTemp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-jobs-"));
  tempDirs.push(dir);
  return dir;
}

interface CapturedJob {
  spec: {
    kind: string;
    label: string;
    owner?: string;
    toolCall?: { callId: string; rootCallId: string };
    run: (handle: {
      append: (text: string, opts?: { channel?: string }) => void;
      updateProgress: (line: string) => void;
    }) => {
      cancel: (reason?: string) => void;
      done: Promise<{ status: string; detail?: string; result?: string }>;
    };
  };
  hooks?: {
    cancel: (reason?: string) => void;
    done: Promise<{ status: string; detail?: string; result?: string }>;
  };
  logs: string[];
  progress: string[];
}

function makeFakeCtx(withJobs: boolean) {
  const state = {
    tools: new Map<string, ToolDefinition>(),
    commands: new Map<
      string,
      { handler: (payload?: unknown) => Promise<{ kind: string; text: string }> }
    >(),
    handlers: new Map<string, (...args: any[]) => unknown>(),
  };
  const jobs: CapturedJob[] = [];
  const services: Record<string, unknown> = {
    tools: {
      register: (tool: ToolDefinition) => {
        state.tools.set(tool.name, tool);
        return () => state.tools.delete(tool.name);
      },
    },
    commands: {
      register: (cmd: {
        name: string;
        handler: (payload?: unknown) => Promise<{ kind: string; text: string }>;
      }) => {
        state.commands.set(cmd.name, cmd);
        return () => state.commands.delete(cmd.name);
      },
    },
  };
  if (withJobs) {
    services.jobs = {
      start: (spec: CapturedJob["spec"]) => {
        const job: CapturedJob = { spec, logs: [], progress: [] };
        jobs.push(job);
        job.hooks = spec.run({
          append: (text) => job.logs.push(text),
          updateProgress: (line) => job.progress.push(line),
        });
        return `anic-wiki-test-${jobs.length}`;
      },
    };
  }
  const ctx = {
    logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }),
    get: (name: string) => services[name],
    on: (event: string, handler: (...args: any[]) => unknown) => {
      state.handlers.set(event, handler);
      return () => state.handlers.delete(event);
    },
    effect: (fn: () => unknown) => fn(),
  };
  return { ctx, state, jobs };
}

async function boot(dir: string, seed: string, withJobs: boolean) {
  const env = {
    ...process.env,
    ANIC_WIKI_HOME: path.join(dir, `home-${seed}`),
    DSH_HOME: path.join(dir, `dsh-${seed}`),
  };
  const fake = makeFakeCtx(withJobs);
  const handle = await createRuntime(
    fake.ctx,
    { observability: { enabled: false }, ui: { enabled: false } },
    { now: () => new Date("2026-12-18T08:00:00.000Z"), env, cwd: dir, idSeed: seed },
  );
  handles.push(handle);
  return { ...fake, handle };
}

async function waitFor(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 2000,
): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await check()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return await check();
}

async function writeLargeDoc(dir: string): Promise<string> {
  const file = path.join(dir, "large-import.md");
  const line = "large import content alpha beta gamma delta epsilon zeta eta theta iota kappa.\n";
  const body =
    "# Large Import\n\n" + line.repeat(Math.ceil((2 * 1024 * 1024 + 4096) / line.length));
  await fs.writeFile(file, body, "utf8");
  return file;
}

afterEach(async () => {
  for (const h of handles.splice(0)) await h.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0))
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

describe("jobs + queue worker integration", () => {
  it("runs large imports and reindex via ctx.jobs and routes capture events through worker jobs", async () => {
    const dir = await makeTemp();
    const bigFile = await writeLargeDoc(dir);
    const { state, jobs, handle } = await boot(dir, "jobs", true);
    const { runtime } = handle;

    const imported = (await state.tools
      .get("awiki_import")!
      .execute(
        { path: bigFile },
        { callId: "call-1", rootCallId: "call-root", agent: { session: { id: "sess-1" } } },
        {},
      )) as ToolEnvelope<{ jobId: string; chunks: number; indexed: boolean; outcome: string }>;
    expect(imported.ok).toBe(true);
    expect(imported.degraded).toBe(false);
    expect(imported.text).toContain("后台导入任务");
    expect(imported.data?.jobId).toBe("anic-wiki-test-1");
    expect(jobs).toHaveLength(1);
    const importJob = jobs[0]!;
    expect(importJob.spec.kind).toBe("anic-wiki-import");
    expect(importJob.spec.owner).toBe("sess-1");
    expect(importJob.spec.toolCall).toEqual({ callId: "call-1", rootCallId: "call-root" });
    const importOutcome = await importJob.hooks!.done;
    expect(importOutcome.status).toBe("completed");
    const importResult = JSON.parse(importOutcome.result ?? "{}") as {
      chunks: number;
      indexed: boolean;
    };
    expect(importResult.chunks).toBeGreaterThan(0);
    expect(importResult.indexed).toBe(true);
    expect(importJob.progress).toEqual(["importing large-import.md", "done"]);
    expect(importJob.logs.some((l) => l.includes("imported large-import.md"))).toBe(true);

    const search = (await state.tools
      .get("awiki_search")!
      .execute({ query: "alpha beta" }, {}, {})) as ToolEnvelope<{
      items: unknown[];
    }>;
    expect(search.ok).toBe(true);
    expect(search.data?.items.length).toBeGreaterThan(0);

    // 相同 sha 再次导入：不需要后台任务
    const unchanged = (await state.tools
      .get("awiki_import")!
      .execute({ path: bigFile }, {}, {})) as ToolEnvelope<{
      outcome: string;
    }>;
    expect(unchanged.ok).toBe(true);
    expect(unchanged.data?.outcome).toBe("unchanged");
    expect(jobs).toHaveLength(1);

    const reindex = await state.commands.get("awiki-reindex")!.handler({
      sessionId: "sess-cmd",
      callId: "cmd-call",
    });
    expect(reindex.kind).toBe("success");
    expect(reindex.text).toContain("anic-wiki-test-2");
    expect(jobs).toHaveLength(2);
    const reindexJob = jobs[1]!;
    expect(reindexJob.spec.kind).toBe("anic-wiki-reindex");
    expect(reindexJob.spec.owner).toBe("sess-cmd");
    expect(reindexJob.spec.toolCall).toEqual({ callId: "cmd-call", rootCallId: "cmd-call" });
    expect((await reindexJob.hooks!.done).status).toBe("completed");

    // session/event 入队 → worker 通过 ctx.jobs 处理 → 生成捕获提案
    const onEvent = state.handlers.get("session/event")!;
    onEvent(
      {
        type: "turn/end",
        data: {
          reason: "completed",
          userText: "我们决定记住这个设计结论：双平面架构长期保留。",
          assistantText: "好的，已确认该方案。",
        },
        session: { id: "sess-1" },
        seq: 7,
        turn: 2,
      },
      undefined,
    );
    const captureStarted = await waitFor(() =>
      jobs.some((j) => j.spec.kind === "anic-wiki-capture"),
    );
    expect(captureStarted).toBe(true);
    const captureJob = jobs.find((j) => j.spec.kind === "anic-wiki-capture")!;
    expect(captureJob.spec.owner).toBe("sess-1");
    await captureJob.hooks!.done;
    const proposals = await runtime.proposals.listAll();
    expect(proposals.some((p) => p.origin === "capture")).toBe(true);
  }, 30_000);

  it("falls back to synchronous execution with degraded:jobs when ctx.jobs is missing", async () => {
    const dir = await makeTemp();
    const bigFile = await writeLargeDoc(dir);
    const { state } = await boot(dir, "nojobs", false);

    const imported = (await state.tools
      .get("awiki_import")!
      .execute({ path: bigFile }, {}, {})) as ToolEnvelope<{
      chunks: number;
      indexed: boolean;
      degradedReasons?: string[];
    }>;
    expect(imported.ok).toBe(true);
    expect(imported.degraded).toBe(true);
    expect(imported.text).toContain("degraded:jobs");
    expect(imported.data?.indexed).toBe(true);
    expect(imported.data?.chunks).toBeGreaterThan(0);
    expect(imported.data?.degradedReasons).toContain("jobs");

    const reindex = await state.commands.get("awiki-reindex")!.handler({});
    expect(reindex.kind).toBe("success");
    expect(reindex.text).toContain("degraded:jobs");

    const onEvent = state.handlers.get("session/event")!;
    onEvent(
      {
        type: "turn/end",
        data: {
          reason: "completed",
          userText: "我们决定记住这个设计结论：双平面架构长期保留。",
          assistantText: "好的，已确认该方案。",
        },
        session: { id: "sess-2" },
        seq: 3,
        turn: 1,
      },
      undefined,
    );
    let created = false;
    for (let i = 0; i < 60 && !created; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
      created = (await handles[handles.length - 1]!.runtime.proposals.listAll()).some(
        (p) => p.origin === "capture",
      );
    }
    expect(created).toBe(true);
  }, 30_000);
});
