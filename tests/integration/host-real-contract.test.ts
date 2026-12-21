/**
 * 真实 DSH 0.3 宿主契约集成测试：
 * 工具注册（output.render 校验）、审批服务真实请求形状与 exec 透传、真实 (session,event) 事件捕获、
 * 无 session 标识 pre-step 的会话反查、ui.routePrefix 接线与注册统计。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import type { ToolDefinition } from "../../src/tools/types";
import type { ToolEnvelope } from "../../src/contracts/errors";

const tempDirs: string[] = [];
const handles: RuntimeHandle[] = [];

async function makeTemp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-real-"));
  tempDirs.push(dir);
  return dir;
}

function makeCtx() {
  const tools = new Map<string, ToolDefinition>();
  const handlers = new Map<string, (...args: any[]) => unknown>();
  const routes: Array<{
    kind: string;
    path: string;
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  }> = [];
  const approvalCalls: Array<Record<string, any>> = [];
  const services: Record<string, unknown> = {
    tools: {
      register: (tool: ToolDefinition) => {
        // 模拟 DSH 真实 assertToolDefinition：缺 output.render 直接抛 TypeError。
        if (!tool.output || typeof tool.output.render !== "function") {
          throw new TypeError(`tool "${tool.name}" must declare output { schema, render }`);
        }
        tools.set(tool.name, tool);
        return () => tools.delete(tool.name);
      },
    },
    approval: {
      setPolicy: () => undefined,
      request: async (req: Record<string, any>) => {
        approvalCalls.push(req);
        if (!req.agent || !req.toolName) throw new Error("invalid DSH approval request");
        return "allowed-once";
      },
    },
    webServer: {
      register: (route: {
        kind: string;
        path: string;
        handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
      }) => {
        routes.push(route);
        return () => {
          routes.length = 0;
        };
      },
    },
    commands: { register: () => () => undefined },
  };
  const ctx = {
    logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }),
    get: (name: string) => services[name],
    on: (event: string, handler: (...args: any[]) => unknown) => {
      handlers.set(event, handler);
      return () => handlers.delete(event);
    },
    effect: (fn: () => unknown) => fn(),
  };
  return { ctx, tools, handlers, routes, approvalCalls };
}

async function callRoute(
  route: { handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> },
  req: { method: string; url: string; headers?: Record<string, string> },
): Promise<number> {
  let status = 0;
  const res = {
    statusCode: 200,
    setHeader() {},
    end() {},
  } as unknown as ServerResponse;
  await route.handler(req as unknown as IncomingMessage, res);
  status = (res as unknown as { statusCode: number }).statusCode;
  return status;
}

async function waitFor(predicate: () => boolean, rounds = 60): Promise<boolean> {
  for (let i = 0; i < rounds; i += 1) {
    if (predicate()) return true;
    await new Promise((r) => setTimeout(r, 10));
  }
  return predicate();
}

afterEach(async () => {
  for (const h of handles.splice(0)) await h.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0))
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

describe("real DSH host contract", () => {
  it("registers tools, honors ui.routePrefix, and forwards live agent to DSH approval", async () => {
    const dir = await makeTemp();
    const fake = makeCtx();
    const handle = await createRuntime(
      fake.ctx,
      {
        ui: { enabled: true, routePrefix: "/api/custom-kb" },
        observability: { enabled: false, sessionRecords: true },
      },
      {
        env: {
          ...process.env,
          ANIC_WIKI_HOME: path.join(dir, "home"),
          DSH_HOME: path.join(dir, "dsh"),
        },
        cwd: dir,
        idSeed: "real-contract",
      },
    );
    handles.push(handle);
    const dto = await handle.runtime.status();
    expect(dto.tools).toEqual({ registered: 11, failed: 0 });
    expect(fake.tools.size).toBe(11);
    expect(dto.host.caps.missing).toContain("sessionRecords");
    expect(fake.routes[0]?.path).toBe("/api/custom-kb");
    expect(
      await callRoute(fake.routes[0]!, {
        method: "GET",
        url: "/api/custom-kb/status",
        headers: { host: "localhost:3080" },
      }),
    ).toBe(200);
    expect(
      await callRoute(fake.routes[0]!, {
        method: "GET",
        url: "/api/anic-wiki/status",
        headers: { host: "localhost:3080" },
      }),
    ).toBe(404);

    const agent = { session: { id: "sess-approval" } };
    const saveTool = fake.tools.get("awiki_memory_save")!;
    const saved = (await saveTool.execute(
      { content: "我们决定采用统一提案审批流程作为长期方案。", target: "chronicle" },
      { agent, name: "awiki_memory_save", callId: "call-1" },
    )) as ToolEnvelope<{ committed: boolean; proposalId: string }>;
    expect(saved.ok).toBe(true);
    expect(saved.data?.committed).toBe(true);
    expect(fake.approvalCalls).toHaveLength(1);
    expect(fake.approvalCalls[0]).toMatchObject({
      agent,
      toolName: "awiki_memory_save",
      callId: "call-1",
      proposalId: saved.data?.proposalId,
    });
    expect(String(fake.approvalCalls[0]!.reason)).toContain(saved.data?.proposalId);

    const pending = (await saveTool.execute(
      { content: "没有工具执行上下文时，这条记录应保持待审，不得绕过审批。" },
      {},
    )) as ToolEnvelope<{ status: string }>;
    expect(pending.ok).toBe(false);
    expect(pending.code).toBe("NOT_APPROVED");
    expect(pending.data?.status).toBe("pending");
    expect(fake.approvalCalls).toHaveLength(1);
    expect(pending.text).toContain("待审");
    const rendered = saveTool.output.render({}, pending);
    expect(rendered[0]?.text).toContain("待审");
  });

  it("resolves pre-step sessions via inbox mapping and captures real session events per turn", async () => {
    const dir = await makeTemp();
    const fake = makeCtx();
    const records: Array<{ session: unknown; type: string; data: Record<string, unknown> }> = [];
    const handle = await createRuntime(
      fake.ctx,
      { observability: { enabled: false, sessionRecords: true }, ui: { enabled: false } },
      {
        env: {
          ...process.env,
          ANIC_WIKI_HOME: path.join(dir, "home"),
          DSH_HOME: path.join(dir, "dsh"),
        },
        cwd: dir,
        idSeed: "real-session",
        saveSessionRecord: async (session, type, data) => {
          records.push({ session, type, data });
          return true;
        },
      },
    );
    handles.push(handle);

    const sample = path.join(dir, "sample.md");
    await fs.writeFile(
      sample,
      "# 知识库\n\n## 预算\n\n证据检索的预算上限为 1200 token，原文出处通过片段偏移定位，引用必须保留 docId 与 chunkId。\n",
      "utf8",
    );
    const imported = (await fake.tools
      .get("awiki_import")!
      .execute({ path: sample }, {})) as ToolEnvelope<{ docId: string }>;
    expect(imported.ok).toBe(true);

    const onPreStep = fake.handlers.get("agent/pre-step")!;
    const onEvent = fake.handlers.get("session/event")!;
    const sessionA = {
      get id() {
        return "sess-A";
      },
    };
    const sessionB = {
      get id() {
        return "sess-B";
      },
    };
    const msgA = {
      id: "msg-a",
      role: "user",
      source: { kind: "user" },
      content: [{ type: "text", text: "原文 证据检索 预算上限 是什么" }],
    };
    const msgB = {
      id: "msg-b",
      role: "user",
      source: { kind: "user" },
      content: [
        {
          type: "text",
          text: "原文 证据检索 预算上限 引用 片段 偏移 规则，我们后续要据此确定知识库的召回参数。",
        },
      ],
    };
    onEvent(sessionA, {
      type: "agent/inbox/spliced",
      seq: 1,
      data: { target: "next-turn", start: 0, inserted: [msgA] },
    });
    onEvent(sessionB, {
      type: "agent/inbox/spliced",
      seq: 2,
      data: { target: "next-turn", start: 0, inserted: [msgB] },
    });

    const next = async (messages: unknown[]) => ({ kind: "enter" as const, messages });
    const decisionA = (await onPreStep(
      { messages: [msgA], turn: 1, step: 1, signal: new AbortController().signal },
      () => next([msgA]),
    )) as {
      messages: Array<{
        id?: string;
        role?: string;
        source?: { kind?: string };
        content?: unknown;
      }>;
    };
    const decisionB = (await onPreStep(
      { messages: [msgB], turn: 1, step: 1, signal: new AbortController().signal },
      () => next([msgB]),
    )) as typeof decisionA;
    expect(decisionA.messages).toHaveLength(2);
    expect(decisionB.messages).toHaveLength(2);
    const injectedA = decisionA.messages[1]!;
    const injectedB = decisionB.messages[1]!;
    for (const injected of [injectedA, injectedB]) {
      expect(typeof injected.id).toBe("string");
      expect(injected.role).toBe("user");
      expect(injected.source?.kind).toBe("plugin:anic-wiki/recall");
      expect(Array.isArray(injected.content)).toBe(true);
      const text = (injected.content as Array<{ type: string; text: string }>)[0]!.text;
      expect(text).toContain("<anic-wiki-recall");
    }
    const recallRecords = records.filter((r) => r.type === "plugin:anic-wiki/recall-decision");
    expect(recallRecords.map((r) => (r.session as { id?: string })?.id)).toEqual([
      "sess-A",
      "sess-B",
    ]);

    // 真实事件流：turn/start → user/message → assistant/message → tool/call → turn/end(reason.kind)
    onEvent(sessionA, { type: "turn/start", data: { turn: 1 } });
    onEvent(sessionA, { type: "user/message", data: msgA });
    onEvent(sessionA, {
      type: "assistant/message",
      data: {
        turn: 1,
        step: 1,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "预算上限是 1200 token。" }],
        },
      },
    });
    onEvent(sessionA, {
      type: "tool/call",
      data: { turn: 1, step: 1, callId: "call-save", name: "awiki_memory_save", arguments: {} },
    });
    onEvent(sessionA, {
      type: "turn/end",
      seq: 10,
      data: { turn: 1, reason: { kind: "completed" } },
    });

    onEvent(sessionB, { type: "turn/start", data: { turn: 1 } });
    onEvent(sessionB, { type: "user/message", data: msgB });
    onEvent(sessionB, {
      type: "user/message",
      data: { id: "inject-b", role: "user", source: injectedB.source, content: injectedB.content },
    });
    onEvent(sessionB, {
      type: "assistant/message",
      data: {
        turn: 1,
        step: 1,
        message: {
          role: "assistant",
          content: [{ type: "text", text: "证据检索预算为 1200 token，引用保留片段偏移。" }],
        },
      },
    });
    onEvent(sessionB, {
      type: "turn/end",
      seq: 11,
      data: { turn: 1, reason: { kind: "completed" } },
    });

    const gotCaptures = await waitFor(
      () => records.filter((r) => r.type === "plugin:anic-wiki/capture-decision").length >= 2,
    );
    expect(gotCaptures).toBe(true);
    const captureRecords = records.filter((r) => r.type === "plugin:anic-wiki/capture-decision");
    const recordA = captureRecords.find((r) => (r.session as { id?: string })?.id === "sess-A");
    const recordB = captureRecords.find((r) => (r.session as { id?: string })?.id === "sess-B");
    expect(recordA?.data.reason).toBe("skipped:memory_save_called");
    expect(recordB?.data.outcome).toBe("queued");
  });
});
