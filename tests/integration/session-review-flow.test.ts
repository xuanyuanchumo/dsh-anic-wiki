/**
 * Phase 2A 会话复盘运行期集成：sessionQuery 适配、工具入口校验、审批提交/待审、去重与页面 lint 闭环。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import type { ToolDefinition } from "../../src/tools/types";
import { sha256Hex } from "../../src/core/hash";
import { lintVault } from "../../src/engines/lint";

const tempDirs: string[] = [];
const handles: RuntimeHandle[] = [];

const P1 = "Node 20 安装 better-sqlite3 时出现 gyp ERR 编译失败，如何修复依赖构建？";
const S1 =
  "修复步骤：升级到 Node 20.11 并重新运行 npm rebuild better-sqlite3，确认 Python 3.12 环境后重新编译。";
const P2 = "Node 20 下安装 better-sqlite3 报 gyp ERR 编译失败，想修复这个构建依赖问题？";
const S2 =
  "解决方案：先升级 Node 到 20.11，清理构建缓存，再执行 npm rebuild better-sqlite3 修复原生依赖。";

async function makeTemp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-review-"));
  tempDirs.push(dir);
  return dir;
}

interface FakeState {
  tools: Map<string, ToolDefinition>;
  approvalCalls: number;
  approvalDecision: string | null;
  filterCalls: Array<{ id: string; filters: unknown[] }>;
  listCalls: number;
}

function makeCtx(options: { withSessionQuery?: boolean; sessions?: unknown[] } = {}) {
  const state: FakeState = {
    tools: new Map(),
    approvalCalls: 0,
    approvalDecision: "approved",
    filterCalls: [],
    listCalls: 0,
  };
  const eventsById: Record<string, Array<Record<string, unknown>>> = {
    s1: [
      { sessionId: "s1", seq: 1, type: "user/message", time: 1, surface: "current", text: P1 },
      { sessionId: "s1", seq: 2, type: "assistant/message", time: 2, surface: "current", text: S1 },
    ],
    s2: [
      { sessionId: "s2", seq: 1, type: "user/message", time: 1, surface: "current", text: P2 },
      { sessionId: "s2", seq: 2, type: "assistant/message", time: 2, surface: "current", text: S2 },
    ],
  };
  const services: Record<string, unknown> = {
    tools: {
      register: (tool: ToolDefinition) => {
        state.tools.set(tool.name, tool);
        return () => state.tools.delete(tool.name);
      },
    },
    approval: {
      request: async () => {
        state.approvalCalls += 1;
        if (state.approvalDecision === null) throw new Error("approval offline");
        return state.approvalDecision;
      },
    },
  };
  if (options.withSessionQuery !== false) {
    services.sessionQuery = {
      listSessions: async () => {
        state.listCalls += 1;
        return (
          options.sessions ?? [
            { header: { id: "live-1", createdAt: 9000 }, live: true, persisted: true },
            {
              header: { id: "sub-1", createdAt: 8000, origin: "subagent" },
              live: false,
              persisted: true,
            },
            { header: { id: "s2", createdAt: 2000 }, live: false, persisted: true },
            { header: { id: "s1", createdAt: 1000 }, live: false, persisted: true },
            { header: { id: "missing-created" }, live: false, persisted: true },
          ]
        );
      },
      filterEvents: async (id: string, filters: unknown[]) => {
        state.filterCalls.push({ id, filters });
        return eventsById[id] ?? [];
      },
    };
  }
  const ctx = {
    logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }),
    get: (name: string) => services[name],
    on: () => () => undefined,
    effect: (fn: () => unknown) => fn(),
  };
  return { ctx, state };
}

async function setup(options: { withSessionQuery?: boolean; sessions?: unknown[] } = {}) {
  const dir = await makeTemp();
  const env = {
    ...process.env,
    ANIC_WIKI_HOME: path.join(dir, "home"),
    DSH_HOME: path.join(dir, "dsh"),
  };
  const { ctx, state } = makeCtx(options);
  const handle = await createRuntime(
    ctx,
    {},
    { now: () => new Date("2026-12-20T08:00:00.000Z"), env, cwd: dir, idSeed: "review" },
  );
  handles.push(handle);
  const tool = state.tools.get("awiki_compile")!;
  return { handle, state, tool, dir };
}

afterEach(async () => {
  for (const h of handles.splice(0)) await h.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("session review compile mode", () => {
  it("generates a cross-session experience proposal, commits via approval and passes lint", async () => {
    const { handle, state, tool } = await setup();
    const env = await tool.execute(
      { sessionReview: true, sessionWindow: 3 },
      { agent: { id: "a" }, name: "awiki_compile" },
    );
    expect(env.ok).toBe(true);
    expect(env.code).toBeNull();
    expect(env.degraded).toBe(true);
    const review = (env.data as any).sessionReview;
    expect(review.available).toBe(true);
    expect(review.generated).toBe(1);
    expect(review.committed).toBe(1);
    expect(review.sessionsUsed).toBe(2);
    expect(review.sessionsScanned).toBe(2);
    expect(state.listCalls).toBe(1);
    expect(state.filterCalls.map((c) => c.id).sort()).toEqual(["s1", "s2"]);
    expect(state.filterCalls[0]!.filters).toEqual([
      { kind: "type", values: ["user/message", "assistant/message"] },
      { kind: "surface", values: ["current"] },
    ]);
    const item = review.items[0];
    expect(item.status).toBe("committed");
    expect(item.suggestion).toBe("NEW");
    expect(item.pageId).toMatch(/^exp-[a-f0-9]{16}$/);
    expect(item.proposalId).toMatch(/^p-[a-f0-9]{16}$/);
    // 原始会话 ID 不进入信封/页面，只保留哈希引用。
    const serialized = JSON.stringify(env);
    expect(serialized).not.toContain('"s1"');
    expect(serialized).not.toContain('"s2"');
    const page = await handle.runtime.wiki.getPage(item.pageId);
    expect(page).toBeDefined();
    expect(page!.kbId).toBe("experience");
    expect(page!.type).toBe("concept");
    expect(page!.sources).toEqual([
      `session:${sha256Hex("session:s1").slice(0, 16)}`,
      `session:${sha256Hex("session:s2").slice(0, 16)}`,
    ]);
    expect(page!.appliesTo).toEqual({ language: "node", versionRange: "20" });
    const lint = await lintVault({
      wiki: handle.runtime.wiki,
      index: handle.runtime.index,
      now: () => new Date("2026-12-20T08:00:00.000Z"),
    });
    expect(lint.issues).toEqual([]);
    expect(lint.ok).toBe(true);
  });

  it("keeps proposal pending when approval is unavailable and is idempotent on rerun", async () => {
    const { handle, state, tool } = await setup();
    state.approvalDecision = null;
    const first = await tool.execute({ sessionReview: true }, { agent: { id: "a" } });
    expect(first.ok).toBe(true);
    const review = (first.data as any).sessionReview;
    expect(review.generated).toBe(1);
    expect(review.pending).toBe(1);
    expect(review.committed).toBe(0);
    expect(await handle.runtime.wiki.getPage(review.items[0].pageId)).toBeUndefined();
    expect(state.approvalCalls).toBe(1);

    const second = await tool.execute({ sessionReview: true }, { agent: { id: "a" } });
    expect(second.ok).toBe(true);
    const review2 = (second.data as any).sessionReview;
    expect(review2.generated).toBe(0);
    expect(review2.skipped).toHaveLength(1);
    expect(review2.skipped[0].suggestion).toBe("IGNORE");
    expect(review2.skipped[0].reason).toBe("duplicate_pending_or_committed");
    expect(state.approvalCalls).toBe(1);
  });

  it("skips gracefully when host sessionQuery is missing", async () => {
    const { tool } = await setup({ withSessionQuery: false });
    const env = await tool.execute({ sessionReview: true });
    expect(env.ok).toBe(true);
    expect(env.degraded).toBe(true);
    const review = (env.data as any).sessionReview;
    expect(review.available).toBe(false);
    expect(review.generated).toBe(0);
    expect(review.degradedReasons).toContain("host_session_query_missing");
  });

  it("excludes side sessions while keeping rewind user sessions eligible", async () => {
    const { state, tool } = await setup({
      sessions: [
        { header: { id: "s2", createdAt: 2000 }, live: false, persisted: true },
        {
          header: { id: "side-1", createdAt: 1500, origin: "side" },
          live: false,
          persisted: true,
        },
        {
          header: { id: "rewind-1", createdAt: 1200, origin: "rewind" },
          live: false,
          persisted: true,
        },
        { header: { id: "s1", createdAt: 1000 }, live: false, persisted: true },
      ],
    });
    const env = await tool.execute({ sessionReview: true, sessionWindow: 3 });
    expect(env.ok).toBe(true);
    expect(state.filterCalls.map((call) => call.id).sort()).toEqual(["rewind-1", "s1", "s2"]);
    const review = (env.data as any).sessionReview;
    expect(review.sessionsScanned).toBe(3);
    expect(review.sessionsUsed).toBe(2);
    expect(JSON.stringify(env)).not.toContain("side-1");
  });

  it("filters sessions by current session cwd and delegationDepth while keeping legacy cwd-less sessions", async () => {
    const root = await makeTemp();
    const wsA = path.join(root, "ws-a");
    const wsB = path.join(root, "ws-b");
    await fs.mkdir(wsA, { recursive: true });
    await fs.mkdir(wsB, { recursive: true });
    const { state, tool } = await setup({
      sessions: [
        {
          header: { id: "s3", createdAt: 3000, cwd: wsB },
          live: false,
          persisted: true,
        },
        {
          header: { id: "child-1", createdAt: 2500, cwd: wsA, delegationDepth: 1 },
          live: false,
          persisted: true,
        },
        {
          header: { id: "s2", createdAt: 2000, cwd: wsA },
          live: false,
          persisted: true,
        },
        {
          header: { id: "s1", createdAt: 1000, cwd: wsA },
          live: false,
          persisted: true,
        },
        { header: { id: "legacy-1", createdAt: 500 }, live: false, persisted: true },
      ],
    });
    const env = await tool.execute(
      { sessionReview: true, sessionWindow: 3 },
      { agent: { id: "a", session: { header: { cwd: wsA } } } },
    );
    expect(env.ok).toBe(true);
    const review = (env.data as any).sessionReview;
    expect(review.workspaceScoped).toBe(true);
    expect(review.sessionsExcludedByWorkspace).toBe(1);
    expect(review.sessionsScanned).toBe(3);
    expect(review.sessionsUsed).toBe(2);
    expect(review.generated).toBe(1);
    expect(state.filterCalls.map((call) => call.id).sort()).toEqual(["legacy-1", "s1", "s2"]);
    const serialized = JSON.stringify(env);
    expect(serialized).not.toContain('"s3"');
    expect(serialized).not.toContain('"child-1"');
    expect(serialized).not.toContain(wsA);
    expect(serialized).not.toContain(wsB);
  });

  it("rejects mixed arguments and out-of-range sessionWindow", async () => {
    const { tool } = await setup();
    const mixed = await tool.execute({ sessionReview: true, summary: "x" });
    expect(mixed.ok).toBe(false);
    expect(mixed.code).toBe("AW_BAD_REQUEST");
    const badWindow = await tool.execute({ sessionReview: true, sessionWindow: 1 });
    expect(badWindow.ok).toBe(false);
    expect(badWindow.code).toBe("AW_BAD_REQUEST");
    const badType = await tool.execute({ sessionReview: "yes" });
    expect(badType.ok).toBe(false);
    expect(badType.code).toBe("AW_BAD_REQUEST");
  });
});
