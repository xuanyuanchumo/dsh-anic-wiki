/**
 * 宿主运行期集成测试：工具注册/导入/检索/读取、逐轮召回注入、审批提案、编译/Lint、
 * 只读 Web API、命令、系统提示快照、捕获队列与卸载释放。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import { apply } from "../../src/index";
import type { ToolDefinition, PublishResult } from "../../src/tools/types";
import type { IncomingMessage, ServerResponse } from "node:http";

const tempDirs: string[] = [];
const handles: RuntimeHandle[] = [];

async function makeTemp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-rt-"));
  tempDirs.push(dir);
  return dir;
}

interface FakeCtxState {
  tools: Map<string, ToolDefinition>;
  commands: Map<
    string,
    { name: string; handler: (payload?: unknown) => Promise<{ kind: string; text: string }> }
  >;
  handlers: Map<string, (...args: any[]) => unknown>;
  routes: Array<{
    kind: string;
    path: string;
    handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
  }>;
  systemPromptText: (() => string) | null;
  approvalDecision: string | null;
  approvalCalls: number;
}

function makeFakeCtx() {
  const state: FakeCtxState = {
    tools: new Map(),
    commands: new Map(),
    handlers: new Map(),
    routes: [],
    systemPromptText: null,
    approvalDecision: "approved",
    approvalCalls: 0,
  };
  const services: Record<string, unknown> = {
    tools: {
      register: (tool: ToolDefinition) => {
        if (!tool.output || typeof tool.output.render !== "function") {
          throw new TypeError(
            `tool "${tool.name}" must declare output { schema, render, presentationMeta? }`,
          );
        }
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
    approval: {
      request: async () => {
        state.approvalCalls += 1;
        if (state.approvalDecision === null) throw new Error("approval service offline");
        return state.approvalDecision;
      },
    },
    systemPrompt: {
      context: (def: { text: string | (() => string) }) => {
        state.systemPromptText =
          typeof def.text === "function" ? def.text : () => def.text as string;
        return () => {
          state.systemPromptText = null;
        };
      },
    },
    webServer: {
      register: (route: {
        kind: string;
        path: string;
        handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
      }) => {
        state.routes.push(route);
        return () => {
          state.routes.length = 0;
        };
      },
    },
  };
  const ctx = {
    logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }),
    get: (name: string) => services[name],
    on: (event: string, handler: (...args: any[]) => unknown) => {
      state.handlers.set(event, handler);
      return () => state.handlers.delete(event);
    },
    effect: (fn: () => unknown) => fn(),
  };
  return { ctx, state };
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
].join("\n");

async function callRoute(
  route: { handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> },
  req: { method: string; url: string; headers?: Record<string, string> },
): Promise<{ status: number; headers: Record<string, string>; body: string }> {
  const headers: Record<string, string> = {};
  let body = "";
  const res = {
    statusCode: 200,
    setHeader(key: string, value: string) {
      headers[key.toLowerCase()] = value;
    },
    end(chunk?: string) {
      body = chunk ?? "";
    },
  } as unknown as ServerResponse;
  await route.handler(req as unknown as IncomingMessage, res);
  return { status: (res as unknown as { statusCode: number }).statusCode, headers, body };
}

afterEach(async () => {
  for (const h of handles.splice(0)) await h.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0))
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

describe("runtime integration", () => {
  it("wires tools, recall injection, approval flows, compile, UI API and commands", async () => {
    const dir = await makeTemp();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    const { ctx, state } = makeFakeCtx();
    const handle = await createRuntime(
      ctx,
      { recall: { enabled: true, deadlineMs: 300 } },
      { now: () => new Date("2026-12-17T08:00:00.000Z"), env, cwd: dir, idSeed: "rt" },
    );
    handles.push(handle);
    const { runtime } = handle;

    // 注册齐全
    expect(state.tools.size).toBe(12);
    expect([...state.tools.keys()]).toEqual(
      expect.arrayContaining([
        "awiki_search",
        "awiki_read",
        "awiki_status",
        "awiki_import",
        "awiki_memory_search",
        "awiki_memory_save",
        "awiki_explain",
        "awiki_compile",
        "awiki_lint",
        "awiki_feedback",
        "awiki_storage",
        "awiki_proposal",
      ]),
    );
    expect([...state.commands.keys()]).toEqual(
      expect.arrayContaining(["awiki-status", "awiki-recall-diagnose", "awiki-reindex"]),
    );
    expect(state.handlers.has("agent/pre-step")).toBe(true);
    expect(state.handlers.has("session/event")).toBe(true);
    expect(state.routes).toHaveLength(1);
    expect(state.systemPromptText?.()).toContain("<anic-wiki-snapshot");

    const exec = async (name: string, args: unknown = {}) => {
      const tool = state.tools.get(name);
      expect(tool, `tool ${name}`).toBeDefined();
      return tool!.execute(args, {}, {});
    };

    // 导入与幂等
    const samplePath = path.join(dir, "sample.md");
    await fs.writeFile(samplePath, sampleDoc, "utf8");
    const imported = await exec("awiki_import", { path: samplePath });
    expect(imported.ok).toBe(true);
    const impData = imported.data as { docId: string; chunks: number; outcome: string };
    expect(impData.outcome).toBe("imported");
    expect(impData.docId).toMatch(/^[a-f0-9]{16}$/);
    expect(impData.chunks).toBeGreaterThanOrEqual(1);
    const again = await exec("awiki_import", { path: samplePath });
    expect((again.data as { outcome: string }).outcome).toBe("unchanged");
    await fs.writeFile(samplePath, `${sampleDoc}\n\n## 新增\n\n新增一段说明文字。\n`, "utf8");
    const conflict = await exec("awiki_import", { path: samplePath });
    expect(conflict.ok).toBe(false);
    expect(conflict.code).toBe("AW_BAD_REQUEST");
    const replaced = await exec("awiki_import", { path: samplePath, replace: true });
    expect(replaced.ok).toBe(true);
    expect((replaced.data as { outcome: string }).outcome).toBe("replaced");

    // 越权路径
    const denied = await exec("awiki_import", {
      path: path.join(os.tmpdir(), "not-allowed-anywhere.md"),
    });
    expect(denied.ok).toBe(false);
    expect(["AW_PATH_DENIED", "AW_NOT_FOUND"]).toContain(denied.code);

    // 检索/读取/状态
    const search = await exec("awiki_search", { query: "证据检索", topK: 5 });
    expect(search.ok).toBe(true);
    const searchData = search.data as {
      items: Array<{ docId: string; chunkId: number; snippet: string }>;
    };
    expect(searchData.items.length).toBeGreaterThan(0);
    expect(searchData.items[0]?.docId).toBe(impData.docId);
    const read = await exec("awiki_read", {
      docId: impData.docId,
      chunkId: 0,
      offset: 0,
      length: 30,
    });
    expect(read.ok).toBe(true);
    expect((read.data as { content: string }).content.length).toBeLessThanOrEqual(30);
    const missingRead = await exec("awiki_read", { docId: "0000000000000000", chunkId: 0 });
    expect(missingRead.ok).toBe(false);
    expect(missingRead.code).toBe("AW_NOT_FOUND");
    const status = await exec("awiki_status", {});
    expect(status.ok).toBe(true);
    const statusData = status.data as {
      evidence: { documents: number; chunks: number };
      ui: { enabled: boolean };
      tools: { registered: number; failed: number };
    };
    expect(statusData.evidence.documents).toBe(1);
    expect(statusData.evidence.chunks).toBeGreaterThanOrEqual(1);
    expect(statusData.ui.enabled).toBe(true);
    expect(statusData.tools).toEqual({ registered: 12, failed: 0 });
    expect(state.tools.size).toBe(12);

    // pre-step：注入一次、重复同 turn 不重复、返回新数组
    const preStep = state.handlers.get("agent/pre-step")!;
    const userMsg = { role: "user", content: "原文 出处 证据检索 的预算是什么？" };
    const next = async () => ({ kind: "enter" as const, messages: [userMsg] });
    const decision = (await preStep(
      { sessionId: "sess-1", turn: 1, step: 0, messages: [userMsg] },
      next,
    )) as {
      kind: string;
      messages: Array<{
        id?: string;
        role: string;
        source?: { kind?: string; traceId?: string };
        content: string | Array<{ type: string; text: string }>;
      }>;
    };
    expect(decision.kind).toBe("enter");
    expect(decision.messages).toHaveLength(2);
    const injected = decision.messages[1]!;
    expect(injected.id).toBeTruthy();
    expect(Array.isArray(injected.content)).toBe(true);
    const injectedText = Array.isArray(injected.content)
      ? injected.content.map((b) => b.text).join("\n")
      : injected.content;
    expect(injected.source?.kind).toBe("plugin:anic-wiki/recall");
    expect(injectedText).toContain("<anic-wiki-recall");
    expect(injectedText).toContain("[证据]");
    const decision2 = (await preStep(
      { sessionId: "sess-1", turn: 1, step: 0, messages: [userMsg] },
      next,
    )) as {
      messages: unknown[];
    };
    expect(decision2.messages).toHaveLength(1);

    // 召回 trace 与解释
    expect(runtime.recall.listTraces(5).length).toBe(1);
    const explain = await exec("awiki_explain", {});
    expect(explain.ok).toBe(true);
    expect((explain.data as { traceId: string }).traceId).toMatch(/^tr-/);
    const diagnose = state.commands.get("awiki-recall-diagnose")!;
    const diagRes = await diagnose.handler({ rawInput: "" });
    expect(diagRes.kind).toBe("success");
    expect(diagRes.text).toContain("anic-wiki recall");

    // memory_save：批准 → 提交；拒绝 → NOT_APPROVED；无审批 → pending
    const saved = await exec("awiki_memory_save", {
      content: "我们决定采用双平面架构作为最终方案。",
      target: "chronicle",
    });
    expect(saved.ok).toBe(true);
    const savedData = saved.data as { pageId: string; proposalId: string; committed: boolean };
    expect(savedData.committed).toBe(true);
    expect(savedData.pageId).toMatch(/^daily-/);
    expect((await runtime.wiki.getPage(savedData.pageId))?.body).toContain("双平面架构");

    state.approvalDecision = "denied";
    const deniedSave = await exec("awiki_memory_save", {
      content: "我们决定尝试一个会被拒绝的提案。",
    });
    expect(deniedSave.ok).toBe(false);
    expect(deniedSave.code).toBe("NOT_APPROVED");
    expect((deniedSave.data as { status: string }).status).toBe("denied");

    state.approvalDecision = null;
    const pendingSave = await exec("awiki_memory_save", {
      content: "无审批通道时这条记录应当保持待审。",
    });
    expect(pendingSave.ok).toBe(false);
    expect(pendingSave.code).toBe("NOT_APPROVED");
    expect((pendingSave.data as { status: string }).status).toBe("pending");

    // 追加到已有页面
    state.approvalDecision = "approved";
    const appended = await exec("awiki_memory_save", {
      content: "补充：保留来源引用。",
      target: "page",
      pageId: savedData.pageId,
    });
    expect(appended.ok).toBe(true);
    expect((await runtime.wiki.getPage(savedData.pageId))?.body).toContain("补充：保留来源引用");

    // 编译：成功、校验失败
    const compiled = await exec("awiki_compile", {
      docId: impData.docId,
      chunkIds: [0],
      summary: "知识图谱设计说明",
      targetPageId: "kg-overview",
    });
    expect(compiled.ok).toBe(true);
    expect((compiled.data as { committed: boolean }).committed).toBe(true);
    const page = await runtime.wiki.getPage("kg-overview");
    expect(page?.body).toContain("## Key Facts");
    expect(page?.sources[0]).toContain(`${impData.docId}#0`);

    const badCompile = await exec("awiki_compile", {
      summary: "非法页面",
      targetPageId: "Bad Page!",
    });
    expect(badCompile.ok).toBe(false);
    expect(badCompile.code).toBe("AW_BAD_REQUEST");
    expect(runtime.errorBook.openCount()).toBeGreaterThanOrEqual(1);

    // memory_search / lint / feedback
    const msearch = await exec("awiki_memory_search", { query: "知识图谱", topK: 5 });
    expect(msearch.ok).toBe(true);
    expect(
      (msearch.data as { items: Array<{ pageId: string }> }).items.some(
        (i) => i.pageId === "kg-overview",
      ),
    ).toBe(true);

    const lint = await exec("awiki_lint", {});
    expect(lint.ok).toBe(true);
    expect(Array.isArray((lint.data as { issues: unknown[] }).issues)).toBe(true);

    const feedback = await exec("awiki_feedback", {
      kind: "wrong",
      targetId: "trace-1",
      note: "测试备注原文不应出现",
    });
    expect(feedback.ok).toBe(true);
    expect(feedback.text).not.toContain("测试备注原文不应出现");
    expect((feedback.data as { noteHash: string }).noteHash).toHaveLength(16);

    // 捕获队列：跳过元指令、完成后入队并形成提案
    const skipped = await runtime.queue.enqueueTurn({
      sessionId: "sess-skip",
      sessionHash: "hash",
      turn: 1,
      seq: 1,
      userText: "继续",
      assistantText: "好的",
      vaultAvailable: true,
      mode: "proposal",
    });
    expect(skipped.outcome).toBe("skipped");
    expect(skipped.reason).toBe("skipped:meta_instruction");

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
    let captureProposal = false;
    for (let i = 0; i < 40 && !captureProposal; i += 1) {
      await new Promise((r) => setTimeout(r, 15));
      captureProposal = (await runtime.proposals.listAll()).some((p) => p.origin === "capture");
    }
    expect(captureProposal).toBe(true);

    // 只读 Web API
    const route = state.routes[0]!;
    expect(route.kind).toBe("prefix");
    expect(route.path).toBe("/api/anic-wiki");
    const rStatus = await callRoute(route, {
      method: "GET",
      url: "/api/anic-wiki/status",
      headers: { host: "localhost:3080" },
    });
    expect(rStatus.status).toBe(200);
    expect(rStatus.headers["cache-control"]).toBe("no-store");
    expect(JSON.parse(rStatus.body).version).toBe("0.11.0");
    const rMaint = await callRoute(route, {
      method: "GET",
      url: "/api/anic-wiki/maintenance",
      headers: { host: "localhost:3080" },
    });
    expect(rMaint.status).toBe(200);
    expect(JSON.parse(rMaint.body)).toMatchObject({
      mode: "local",
      capabilities: { rebuild: true, backup: true },
    });
    const rSearch = await callRoute(route, {
      method: "GET",
      url: "/api/anic-wiki/search?q=%E8%AF%81%E6%8D%AE%E6%A3%80%E7%B4%A2&limit=5",
      headers: { host: "localhost:3080" },
    });
    expect(rSearch.status).toBe(200);
    expect(JSON.parse(rSearch.body).items.length).toBeGreaterThan(0);
    const rPost = await callRoute(route, {
      method: "POST",
      url: "/api/anic-wiki/status",
      headers: { host: "localhost:3080" },
    });
    expect(rPost.status).toBe(405);
    const rCross = await callRoute(route, {
      method: "GET",
      url: "/api/anic-wiki/status",
      headers: { host: "localhost:3080", origin: "https://evil.example" },
    });
    expect(rCross.status).toBe(403);
    const rSite = await callRoute(route, {
      method: "GET",
      url: "/api/anic-wiki/status",
      headers: { host: "localhost:3080", "sec-fetch-site": "cross-site" },
    });
    expect(rSite.status).toBe(403);
    const rMissingQ = await callRoute(route, {
      method: "GET",
      url: "/api/anic-wiki/search",
      headers: { host: "localhost:3080" },
    });
    expect(rMissingQ.status).toBe(400);
    const rLongQ = await callRoute(route, {
      method: "GET",
      url: `/api/anic-wiki/search?q=${"x".repeat(501)}&limit=99`,
      headers: { host: "localhost:3080" },
    });
    expect(rLongQ.status).toBe(400);
    expect(JSON.parse(rLongQ.body).error).toBe("q_too_long");
    const rMaxQ = await callRoute(route, {
      method: "GET",
      url: `/api/anic-wiki/search?q=${"x".repeat(500)}&limit=99`,
      headers: { host: "localhost:3080" },
    });
    expect(rMaxQ.status).toBe(200);
    const rUnknown = await callRoute(route, {
      method: "GET",
      url: "/api/anic-wiki/nope",
      headers: { host: "localhost:3080" },
    });
    expect(rUnknown.status).toBe(404);
    const rHead = await callRoute(route, {
      method: "HEAD",
      url: "/api/anic-wiki/status",
      headers: { host: "localhost:3080" },
    });
    expect(rHead.status).toBe(200);
    expect(rHead.body).toBe("");

    // 命令
    const statusCmd = state.commands.get("awiki-status")!;
    const statusRes = await statusCmd.handler({});
    expect(statusRes.kind).toBe("success");
    expect(statusRes.text).toContain("anic-wiki 0.11.0");
    const reindexCmd = state.commands.get("awiki-reindex")!;
    expect((await reindexCmd.handler({})).kind).toBe("success");

    // 卸载清理
    await handle.dispose();
    handles.pop();
    expect(state.tools.size).toBe(0);
    expect(state.commands.size).toBe(0);
    expect(state.handlers.size).toBe(0);
  }, 30_000);

  it("degrades safely when optional host services are missing", async () => {
    const dir = await makeTemp();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    const ctx = {
      logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }),
      get: () => undefined,
      on: undefined,
      effect: undefined,
    };
    const handle = await createRuntime(
      ctx,
      { observability: { enabled: false }, ui: { enabled: false } },
      { env, cwd: dir, idSeed: "bare" },
    );
    handles.push(handle);
    const dto = await handle.runtime.status();
    expect(dto.ui.enabled).toBe(false);
    expect(dto.observability.enabled).toBe(false);
    expect(dto.host.caps.available).toBe(0);
    expect(dto.degraded.length).toBeGreaterThanOrEqual(0);
    const res = await handle.runtime.publishProposal({
      proposalId: "p-bare",
      kind: "page",
      targetPageId: "demo",
      baseSha256: null,
      patch: {
        operation: "create",
        title: "Demo",
        type: "daily",
        aliases: [],
        tags: [],
        summary: "s",
        body: "b",
        sources: [],
      },
      sources: [],
      summary: "s",
      origin: "compile",
      originRef: "o",
      status: "pending",
      createdAt: "2026-01-01T00:00:00.000Z",
      expiresAt: "2026-01-02T00:00:00.000Z",
    } satisfies import("../../src/contracts/ports").ProposalRecord);
    expect((res as PublishResult).status).toBe("pending");
    expect(await fs.readdir(handle.paths.home)).not.toContain("observability");
    await handle.dispose();
    handles.pop();
  });

  it("apply returns a Cordis effect cleanup function and releases registrations", async () => {
    const dir = await makeTemp();
    const saved = { ANIC_WIKI_HOME: process.env.ANIC_WIKI_HOME, DSH_HOME: process.env.DSH_HOME };
    process.env.ANIC_WIKI_HOME = path.join(dir, "home");
    process.env.DSH_HOME = path.join(dir, "dsh");
    let cleanup: (() => Promise<void>) | undefined;
    try {
      const { ctx, state } = makeFakeCtx();
      cleanup = await apply(ctx, { observability: { enabled: false }, ui: { enabled: false } });
      expect(typeof cleanup).toBe("function");
      expect(state.tools.size).toBe(12);
      expect(state.commands.size).toBeGreaterThan(0);
      await cleanup?.();
      cleanup = undefined;
      expect(state.tools.size).toBe(0);
      expect(state.commands.size).toBe(0);
    } finally {
      if (cleanup) await cleanup().catch(() => undefined);
      if (saved.ANIC_WIKI_HOME === undefined) delete process.env.ANIC_WIKI_HOME;
      else process.env.ANIC_WIKI_HOME = saved.ANIC_WIKI_HOME;
      if (saved.DSH_HOME === undefined) delete process.env.DSH_HOME;
      else process.env.DSH_HOME = saved.DSH_HOME;
    }
  });
});
