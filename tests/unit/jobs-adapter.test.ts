/**
 * JobsAdapter 单元测试：ctx.jobs.start 参数映射、进度/日志/取消/失败终态、上下文提取与失败回退。
 */
import { describe, expect, it } from "vite-plus/test";
import {
  JobsAdapter,
  createJobsAdapter,
  extractJobContext,
  type JobOutcomeLike,
} from "../../src/host/jobs-adapter";

interface CapturedSpec {
  kind: string;
  label: string;
  owner?: string;
  toolCall?: { callId: string; rootCallId: string };
  outputLimitBytes?: number;
  run: (handle: {
    append: (text: string, opts?: { channel?: string }) => void;
    updateProgress: (line: string) => void;
  }) => { cancel: (reason?: string) => void; done: Promise<JobOutcomeLike> };
}

function makeJobsCtx() {
  const captured: { spec?: CapturedSpec; hooks?: ReturnType<CapturedSpec["run"]> } = {};
  const logs: string[][] = [];
  const progress: string[] = [];
  const ctx = {
    get: (name: string) =>
      name === "jobs"
        ? {
            start: (spec: CapturedSpec) => {
              captured.spec = spec;
              captured.hooks = spec.run({
                append: (text) => logs.push([text]),
                updateProgress: (line) => progress.push(line),
              });
              return "import-abc123";
            },
          }
        : undefined,
  };
  return { ctx, captured, logs, progress };
}

function makeLogger() {
  const warns: string[] = [];
  return {
    logger: { info: () => undefined, warn: (m: string) => warns.push(m), error: () => undefined },
    warns,
  };
}

describe("jobs adapter", () => {
  it("detects availability and returns jobs_unavailable without a start method", () => {
    expect(createJobsAdapter({ get: () => undefined }).available).toBe(false);
    expect(createJobsAdapter({ get: () => ({}) }).available).toBe(false);
    const res = createJobsAdapter({ get: () => undefined }).startTask({
      kind: "anic-wiki-import",
      label: "x",
      task: () => "ok",
    });
    expect(res).toEqual({ ok: false, reason: "jobs_unavailable" });
  });

  it("maps spec fields, forwards progress/log output, and resolves completed result JSON", async () => {
    const { ctx, captured, logs, progress } = makeJobsCtx();
    const adapter = new JobsAdapter(ctx);
    expect(adapter.available).toBe(true);
    const res = adapter.startTask({
      kind: "anic-wiki-import",
      label: "anic-wiki import big.md",
      owner: "sess-1",
      toolCall: { callId: "call-1", rootCallId: "call-0" },
      outputLimitBytes: 4096,
      task: async (job) => {
        job.progress("working");
        expect(job.signal.aborted).toBe(false);
        job.append("chunk done\n");
        return { chunks: 12 };
      },
    });
    if (!res.ok) throw new Error("expected ok");
    expect(res.jobId).toBe("import-abc123");
    expect(captured.spec?.kind).toBe("anic-wiki-import");
    expect(captured.spec?.label).toBe("anic-wiki import big.md");
    expect(captured.spec?.owner).toBe("sess-1");
    expect(captured.spec?.toolCall).toEqual({ callId: "call-1", rootCallId: "call-0" });
    expect(captured.spec?.outputLimitBytes).toBe(4096);
    const outcome = await res.done;
    expect(outcome.status).toBe("completed");
    expect(JSON.parse(outcome.result ?? "{}")).toEqual({ chunks: 12 });
    expect(progress).toEqual(["working"]);
    expect(logs).toEqual([["chunk done\n"]]);
  });

  it("maps cancellation to killed and propagates AbortSignal", async () => {
    const { ctx, captured } = makeJobsCtx();
    const adapter = new JobsAdapter(ctx);
    let aborted = false;
    const res = adapter.startTask({
      kind: "anic-wiki-capture",
      label: "capture",
      task: (job) =>
        new Promise((resolve) => {
          job.signal.addEventListener("abort", () => {
            aborted = true;
            resolve("late");
          });
          setTimeout(() => captured.hooks?.cancel("user-stop"), 5);
        }),
    });
    if (!res.ok) throw new Error("expected ok");
    const outcome = await res.done;
    expect(aborted).toBe(true);
    expect(outcome).toEqual({ status: "killed", detail: "user-stop" });
    captured.hooks?.cancel("again"); // 幂等
    expect(await res.done).toEqual({ status: "killed", detail: "user-stop" });
  });

  it("maps task exceptions to failed outcome without rejecting done", async () => {
    const { ctx } = makeJobsCtx();
    const res = new JobsAdapter(ctx).startTask({
      kind: "anic-wiki-reindex",
      label: "reindex",
      task: () => {
        throw new Error("boom");
      },
    });
    if (!res.ok) throw new Error("expected ok");
    expect(await res.done).toEqual({ status: "failed", detail: "boom" });
  });

  it("falls back when jobs.start throws or returns no id and logs a warning", () => {
    const { logger, warns } = makeLogger();
    const throwing = createJobsAdapter(
      {
        get: () => ({
          start: () => {
            throw new Error("owner_not_live");
          },
        }),
      },
      logger,
    );
    const res = throwing.startTask({ kind: "k", label: "l", task: () => undefined });
    expect(res).toEqual({ ok: false, reason: "owner_not_live" });
    expect(warns[0]).toContain("jobs.start 失败");

    const noId = createJobsAdapter({ get: () => ({ start: () => "" }) });
    expect(noId.startTask({ kind: "k", label: "l", task: () => undefined })).toEqual({
      ok: false,
      reason: "jobs_start_no_id",
    });
  });

  it("extracts owner and toolCall hints defensively from tool execution contexts", () => {
    expect(extractJobContext(null)).toEqual({});
    expect(extractJobContext({})).toEqual({});
    expect(
      extractJobContext({
        callId: "c1",
        rootCallId: "r1",
        agent: { session: { id: "s1" } },
      }),
    ).toEqual({ owner: "s1", toolCall: { callId: "c1", rootCallId: "r1" } });
    expect(extractJobContext({ sessionId: "s2", callId: "c2" })).toEqual({
      owner: "s2",
      toolCall: { callId: "c2", rootCallId: "c2" },
    });
    expect(extractJobContext({ session: { id: "s3" } })).toEqual({ owner: "s3" });
  });
});
