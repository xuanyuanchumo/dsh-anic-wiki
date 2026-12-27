/**
 * 第八轮会话集成回归：inject 遥测只在本次实际追加注入消息时发出一次；
 * 未命中/已有注入消息/去重/超时/卸载/关闭观测均不产生 inject 事件，事件不含正文。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { promises as fs } from "node:fs";
import path from "node:path";
import { SessionIntegration } from "../../src/host/session-integration";
import { createObservabilityRuntime } from "../../src/host/observability-runtime";
import { StatsStore } from "../../src/stores/stats-store";
import { FileGuard } from "../../src/stores/file-guard";
import { localDateKey } from "../../src/core/temporal";
import type { RecallResult } from "../../src/engines/recall";
import type { BudgetPlan } from "../../src/core/budget";
import type { PreStepDecision } from "../../src/host/session-events";
import type { ActivityEvent } from "../../src/contracts/events";
import { handles, makeFakeCtx, makeTemp, resetRuntimeHarness } from "./runtime-helpers";
import { createRuntime } from "../../src/host/runtime";

afterEach(resetRuntimeHarness);

function plan(inject: boolean): BudgetPlan {
  return {
    route: "evidence" as const,
    inject,
    items: inject
      ? ([
          { id: "doc#0", plane: "evidence", tokens: 21, score: 1, rank: 1, lane: "lexical" },
        ] as BudgetPlan["items"])
      : [],
    tokens: { evidence: inject ? 21 : 0, wiki: 0, total: inject ? 21 : 0 },
    droppedIds: [],
    droppedPlanes: null,
    reason: inject ? "selected" : "empty",
  };
}

function fakeRecall(impl: (input: { query: string }) => Promise<Partial<RecallResult>>) {
  return {
    recall: vi.fn(async (input: { query: string }) => {
      const partial = await impl(input);
      const p = partial.plan ?? plan(Boolean(partial.messageText));
      return {
        plan: p,
        trace: {
          traceId: "tr-r8-inject",
          sessionHash: "s",
          turn: 1,
          route: "evidence",
          reason: p.reason,
          latencyMs: 2,
          tokens: p.tokens,
          droppedIds: [],
          droppedPlanes: null,
          degraded: false,
          createdAt: "2026-12-26T00:00:00.000Z",
          kbScope: [],
          candidates: [],
          budget: { max: 1200, evidence: 720, wiki: 480 },
          ...partial.trace,
        },
        messageText: partial.messageText ?? "",
        evidenceItems: [],
        wikiItems: [],
      } satisfies RecallResult;
    }),
    listTraces: () => [],
  };
}

function makeSession(
  recall: unknown,
  overrides: { emit?: (e: ActivityEvent) => void; now?: () => Date } = {},
) {
  const now = overrides.now ?? (() => new Date("2026-12-26T08:00:00.000Z"));
  const events: ActivityEvent[] = [];
  const emit = overrides.emit ?? ((e: ActivityEvent) => events.push(e));
  const session = new SessionIntegration({
    version: "0.12.0-test",
    config: {
      recall: { enabled: true, deadlineMs: 200 },
      audit: { sessionRecords: false },
      compilation: { autoCapture: { mode: "off" } },
      knowledgeBases: { defaultWrite: "general", recallScope: [], custom: [] },
    } as never,
    logger: {},
    now,
    emit,
    recall: recall as never,
    queue: { enqueueTurn: vi.fn() } as never,
    probe: {} as never,
    degraded: () => [],
    vaultAvailable: () => true,
    proposalCount: async () => 0,
  });
  return { session, events };
}

const userMsg = { role: "user", content: "原文 出处 证据检索 的预算是什么？" };
const enter = async () => ({ kind: "enter" as const, messages: [userMsg] });
const injected = {
  id: "prior",
  role: "user",
  source: { kind: "plugin:anic-wiki/recall" },
  content: "old",
};

describe("SessionIntegration inject telemetry (round 8)", () => {
  it("emits exactly one metadata-only inject event after a message is actually appended", async () => {
    const { session, events } = makeSession(
      fakeRecall(async () => ({ messageText: "<anic-wiki-recall>正文机密</anic-wiki-recall>" })),
    );
    const decision = await session.handlePreStep(
      { sessionId: "sess-inject", turn: 1, messages: [userMsg] },
      enter,
    );
    expect(decision.messages).toHaveLength(2);
    const injectEvents = events.filter((e) => e.type === "inject");
    expect(injectEvents).toHaveLength(1);
    expect(injectEvents[0]).toMatchObject({
      ts: "2026-12-26T08:00:00.000Z",
      type: "inject",
      traceId: "tr-r8-inject",
      tokens: 21,
      kind: "evidence",
      ids: ["doc#0"],
      truncated: false,
    });
    expect(JSON.stringify(injectEvents[0])).not.toContain("正文机密");
    expect(events.filter((e) => e.type === "recall")).toHaveLength(1);

    // 只有 Wiki 命中时 kind 为 wiki；有预算丢弃时 truncated=true。
    const wikiOnly = makeSession(
      fakeRecall(async () => ({
        plan: {
          ...plan(true),
          items: [{ id: "page-wiki", plane: "wiki", tokens: 9, score: 0.5, rank: 1, lane: "rrf" }],
          tokens: { evidence: 0, wiki: 9, total: 9 },
          droppedIds: ["wiki:page-dropped"],
          droppedPlanes: "wiki",
        },
        messageText: "<anic-wiki-recall>wiki only</anic-wiki-recall>",
      })),
    );
    const wikiDecision = await wikiOnly.session.handlePreStep(
      { sessionId: "sess-wiki", turn: 1, messages: [userMsg] },
      enter,
    );
    expect(wikiDecision.messages).toHaveLength(2);
    expect(wikiOnly.events.find((e) => e.type === "inject")).toMatchObject({
      kind: "wiki",
      ids: ["page-wiki"],
      tokens: 9,
      truncated: true,
    });
  });

  it("does not emit inject when the recall plan declines or returns no message", async () => {
    const declined = makeSession(fakeRecall(async () => ({ plan: plan(false), messageText: "" })));
    const d1 = await declined.session.handlePreStep(
      { sessionId: "s1", turn: 1, messages: [userMsg] },
      enter,
    );
    expect(d1.messages).toHaveLength(1);
    expect(declined.events.filter((e) => e.type === "inject")).toHaveLength(0);

    const emptyText = makeSession(fakeRecall(async () => ({ plan: plan(true), messageText: "" })));
    const d2 = await emptyText.session.handlePreStep(
      { sessionId: "s2", turn: 1, messages: [userMsg] },
      enter,
    );
    expect(d2.messages).toHaveLength(1);
    expect(emptyText.events.filter((e) => e.type === "inject")).toHaveLength(0);
  });

  it("does not emit inject on duplicate turn or when a recall message is already present", async () => {
    const { session, events } = makeSession(
      fakeRecall(async () => ({ messageText: "<anic-wiki-recall>ok</anic-wiki-recall>" })),
    );
    await session.handlePreStep({ sessionId: "s", turn: 1, messages: [userMsg] }, enter);
    await session.handlePreStep({ sessionId: "s", turn: 1, messages: [userMsg] }, enter);
    expect(events.filter((e) => e.type === "inject")).toHaveLength(1);

    const existing = makeSession(
      fakeRecall(async () => ({ messageText: "<anic-wiki-recall>ok</anic-wiki-recall>" })),
    );
    const d = await existing.session.handlePreStep(
      { sessionId: "s2", turn: 2, messages: [userMsg] },
      async () => ({ kind: "enter" as const, messages: [userMsg, injected] }),
    );
    expect(d.messages).toHaveLength(2);
    expect(existing.events.filter((e) => e.type === "inject")).toHaveLength(0);
  });

  it("does not emit inject on timeout, disposal, or when observability is disabled", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = makeSession(
      fakeRecall(async () => {
        await gate;
        return { messageText: "<anic-wiki-recall>late</anic-wiki-recall>" };
      }),
    );
    const d = await slow.session.handlePreStep(
      { sessionId: "slow", turn: 1, messages: [userMsg] },
      enter,
    );
    expect(d.messages).toHaveLength(1);
    expect(slow.events.filter((e) => e.type === "inject")).toHaveLength(0);
    release();
    await slow.session.flush();

    let resolveNext!: (v: PreStepDecision) => void;
    const nextGate = new Promise<PreStepDecision>((resolve) => {
      resolveNext = resolve;
    });
    const disposed = makeSession(
      fakeRecall(async () => ({ messageText: "<anic-wiki-recall>ok</anic-wiki-recall>" })),
    );
    const step = disposed.session.handlePreStep(
      { sessionId: "hot", turn: 1, messages: [userMsg] },
      () => nextGate,
    );
    const flushing = disposed.session.dispose();
    resolveNext({ kind: "enter", messages: [userMsg] });
    const hotDecision = (await step) as { messages: unknown[] };
    await flushing;
    expect(hotDecision.messages).toHaveLength(1);
    expect(disposed.events.filter((e) => e.type === "inject")).toHaveLength(0);

    const dir = await makeTemp();
    const guard = new FileGuard([dir]);
    let enabled = true;
    const now = () => new Date("2026-12-26T08:00:00.000Z");
    const obs = createObservabilityRuntime({
      dir,
      guard,
      now,
      enabled: () => enabled,
      retentionDays: () => 30,
    });
    await obs.ready;
    const off = makeSession(
      fakeRecall(async () => ({ messageText: "<anic-wiki-recall>ok</anic-wiki-recall>" })),
      { emit: (e) => obs.emit(e), now },
    );
    enabled = false;
    const dOff = await off.session.handlePreStep(
      { sessionId: "off", turn: 1, messages: [userMsg] },
      enter,
    );
    expect(dOff.messages).toHaveLength(2);
    await obs.flush();
    expect(await fs.readdir(dir).catch(() => [])).toEqual([]);
    await obs.dispose();
  });

  it("persists inject events into StatsStore counters through the runtime emit pipeline", async () => {
    const dir = await makeTemp();
    const guard = new FileGuard([dir]);
    const now = new Date("2026-12-26T08:00:00.000Z");
    const stats = new StatsStore(StatsStore.file(dir), guard, 30);
    const { session, events } = makeSession(
      fakeRecall(async () => ({ messageText: "<anic-wiki-recall>ok</anic-wiki-recall>" })),
      {
        emit: (e) => {
          events.push(e);
          stats.record(e, now);
        },
        now: () => now,
      },
    );
    await session.handlePreStep({ sessionId: "persist", turn: 1, messages: [userMsg] }, enter);
    await stats.flush();
    const bucket = (await stats.snapshot()).days[localDateKey(now)];
    expect(bucket?.injectCount).toBe(1);
    expect(bucket?.recallCount).toBe(1);
    expect(bucket?.tokensTotal).toBe(21);
  });

  it("wires runtime emit to the observability sink for a real pre-step injection", async () => {
    const dir = await makeTemp();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    const { ctx, state } = makeFakeCtx();
    const handle = await createRuntime(
      ctx,
      { recall: { enabled: true, deadlineMs: 500 }, ui: { enabled: false } },
      { now: () => new Date("2026-12-26T08:00:00.000Z"), env, cwd: dir, idSeed: "r8" },
    );
    handles.push(handle);
    const sample = path.join(dir, "sample.md");
    await fs.writeFile(
      sample,
      "# 预算\n\n证据检索的预算上限为 1200 token，原文出处通过片段偏移定位。\n",
      "utf8",
    );
    const imported = (await state.tools.get("awiki_import")!.execute({ path: sample }, {}, {})) as {
      ok: boolean;
    };
    expect(imported.ok).toBe(true);
    const msg = { role: "user", content: "原文 出处 证据检索 的预算上限是什么？" };
    const decision = (await state.handlers.get("agent/pre-step")!(
      { sessionId: "rt-r8", turn: 1, messages: [msg] },
      async () => ({ kind: "enter", messages: [msg] }),
    )) as { messages: unknown[] };
    expect(decision.messages).toHaveLength(2);
    const obsDir = path.join(dir, "home", "observability");
    // 观测双通道异步落盘：轮询到 stats.json 出现（仍在运行期，卸载会按设计清理目录）。
    let files: string[] = [];
    for (let i = 0; i < 200; i += 1) {
      files = await fs.readdir(obsDir).catch(() => []);
      const jsonlReady = files.some((f) => f.startsWith("events-") && f.endsWith(".jsonl"));
      if (files.includes("stats.json") && jsonlReady) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(files).toContain("stats.json");
    const jsonl = files.find((f) => f.startsWith("events-") && f.endsWith(".jsonl"));
    expect(jsonl).toBeTruthy();
    // 观测 sink 按日追加串行写：需等待 inject 行落盘，再校验字段与统计。
    let injects: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 200 && injects.length === 0; i += 1) {
      const rows = (await fs.readFile(path.join(obsDir, jsonl!), "utf8"))
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Record<string, unknown>);
      injects = rows.filter((r) => r.type === "inject");
      if (injects.length === 0) await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(injects).toHaveLength(1);
    expect(injects[0]).toMatchObject({ traceId: expect.any(String), tokens: expect.any(Number) });
    expect(JSON.stringify(injects[0])).not.toContain("原文 出处");
    let injectCount = 0;
    let recallCount = 0;
    for (let i = 0; i < 200; i += 1) {
      const stats = JSON.parse(await fs.readFile(path.join(obsDir, "stats.json"), "utf8")) as {
        days: Record<string, { injectCount: number; recallCount: number }>;
      };
      injectCount = stats.days["2026-12-26"]?.injectCount ?? 0;
      recallCount = stats.days["2026-12-26"]?.recallCount ?? 0;
      if (injectCount === 1 && recallCount === 1) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(injectCount).toBe(1);
    expect(recallCount).toBe(1);
    await handle.dispose();
    expect(await fs.readdir(obsDir).catch(() => [])).toEqual([]);
  });
});
