/**
 * 多知识库端到端集成测试（FR-29/FR-30）：导入归属、改库重索引、召回范围、编译/记忆/工具 kb 参数、
 * StatusDto 摘要与只读 Web `/search?kb=` 校验。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import type { ToolDefinition } from "../../src/tools/types";
import type { IncomingMessage, ServerResponse } from "node:http";

const tempDirs: string[] = [];
const handles: RuntimeHandle[] = [];

async function makeTemp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-kb-flow-"));
  tempDirs.push(dir);
  return dir;
}

type Route = {
  kind: string;
  path: string;
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>;
};

function makeFakeCtx() {
  const tools = new Map<string, ToolDefinition>();
  const routes: Route[] = [];
  const handlers = new Map<string, (...args: unknown[]) => void>();
  const services: Record<string, unknown> = {
    tools: {
      register: (tool: ToolDefinition) => {
        tools.set(tool.name, tool);
        return () => tools.delete(tool.name);
      },
    },
    commands: { register: () => () => undefined },
    approval: { request: async () => "approved" },
    systemPrompt: { context: () => () => undefined },
    webServer: {
      register: (route: Route) => {
        routes.push(route);
        return () => {
          routes.length = 0;
        };
      },
    },
  };
  const ctx = {
    logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }),
    get: (name: string) => services[name],
    on: (name: string, handler: (...args: unknown[]) => void) => {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
    effect: (fn: () => unknown) => fn(),
  };
  return { ctx, tools, routes, handlers };
}

async function callRoute(
  route: Route,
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

describe("knowledge-base end-to-end flow", () => {
  it("routes import/recall/compile/memory/tools/web by knowledge base with validation and summaries", async () => {
    const dir = await makeTemp();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    const { ctx, tools, routes } = makeFakeCtx();
    const handle = await createRuntime(
      ctx,
      {
        recall: { enabled: true, deadlineMs: 500 },
        knowledgeBases: {
          defaultWrite: "ops",
          recallScope: ["experience"],
          custom: [
            { id: "ops", label: "运维库", description: "值班发布", captureMode: "proposal" },
          ],
        },
      },
      { now: () => new Date("2026-12-20T08:00:00.000Z"), env, cwd: dir, idSeed: "kb" },
    );
    handles.push(handle);
    const { runtime } = handle;
    const exec = async (name: string, args: unknown = {}) => {
      const tool = tools.get(name);
      expect(tool, `tool ${name}`).toBeDefined();
      return tool!.execute(args, {}, {});
    };

    const docA = path.join(dir, "a.md");
    const docB = path.join(dir, "b.md");
    const docC = path.join(dir, "c.md");
    await fs.writeFile(
      docA,
      "# 运维\n\n## 流程\n\n共享词 发布流程需要双人复核与回滚预案。\n",
      "utf8",
    );
    await fs.writeFile(
      docB,
      "# 经验\n\n## 复盘\n\n共享词 故障复盘沉淀为可复用检查清单。\n",
      "utf8",
    );
    await fs.writeFile(docC, "# 项目\n\n## 约束\n\n共享词 项目交付必须保留审计记录。\n", "utf8");

    const impA = await exec("awiki_import", { path: docA });
    expect(impA.ok).toBe(true);
    const aId = (impA.data as { docId: string; kbId: string }).docId;
    expect((impA.data as { kbId: string }).kbId).toBe("ops");
    const impB = await exec("awiki_import", { path: docB, kb: "experience" });
    const bId = (impB.data as { docId: string; kbId: string }).docId;
    expect((impB.data as { kbId: string }).kbId).toBe("experience");
    const impC = await exec("awiki_import", { path: docC, kb: "project" });
    expect((impC.data as { kbId: string }).kbId).toBe("project");

    const badImportKb = await exec("awiki_import", { path: docB, kb: "ghost" });
    expect(badImportKb.ok).toBe(false);
    expect(badImportKb.code).toBe("AW_BAD_REQUEST");
    const badRel = JSON.parse(
      JSON.stringify(
        await exec("awiki_import", { path: path.join(os.tmpdir(), "nope-kb.md"), kb: "ghost" }),
      ),
    ) as { ok: boolean };
    expect(badRel.ok).toBe(false);

    // 同 sha 改归属：无需 replace 即重索引
    const moved = await exec("awiki_import", { path: docA, kb: "project" });
    expect(moved.ok).toBe(true);
    expect((moved.data as { outcome: string; kbId: string }).outcome).toBe("replaced");
    expect((moved.data as { kbId: string }).kbId).toBe("project");
    expect((await runtime.index.getDocument(aId))?.kbId).toBe("project");
    const movedBack = await exec("awiki_import", { path: docA, kb: "experience" });
    expect((movedBack.data as { kbId: string }).kbId).toBe("experience");

    // awiki_search 的 kb 过滤与未知知识库拒绝
    const searchExp = await exec("awiki_search", { query: "共享词", topK: 10, kb: "experience" });
    expect(searchExp.ok).toBe(true);
    expect((searchExp.data as { kb: string }).kb).toBe("experience");
    const expItems = (searchExp.data as { items: Array<{ docId: string }> }).items;
    expect(expItems.length).toBeGreaterThan(0);
    expect(expItems.every((i) => i.docId !== (impC.data as { docId: string }).docId)).toBe(true);
    const badSearchKb = await exec("awiki_search", { query: "共享词", kb: "ghost" });
    expect(badSearchKb.ok).toBe(false);
    expect(badSearchKb.code).toBe("AW_BAD_REQUEST");

    // 召回范围：默认读配置 recallScope=experience，可显式覆盖或清空
    const rDefault = await runtime.recall.recall({ query: "共享词 流程是什么？" });
    expect(rDefault.trace.kbScope).toEqual(["experience"]);
    expect(
      rDefault.evidenceItems.every((i) => i.docId !== (impC.data as { docId: string }).docId),
    ).toBe(true);
    const rProject = await runtime.recall.recall({
      query: "共享词 流程是什么？",
      kbIds: ["project"],
    });
    expect(rProject.trace.kbScope).toEqual(["project"]);
    expect(rProject.evidenceItems.map((i) => i.docId)).toEqual([
      (impC.data as { docId: string }).docId,
    ]);
    const rAll = await runtime.recall.recall({ query: "共享词 流程是什么？", kbIds: [] });
    expect(rAll.trace.kbScope).toEqual([]);
    const allDocs = new Set(rAll.evidenceItems.map((i) => i.docId));
    expect(allDocs.has(bId)).toBe(true);
    expect(allDocs.has((impC.data as { docId: string }).docId)).toBe(true);

    // 编译与 Wiki 页面归属
    const compiled = await exec("awiki_compile", {
      docId: bId,
      chunkIds: [0],
      summary: "经验页面摘要",
      targetPageId: "exp-page",
      kb: "experience",
    });
    expect(compiled.ok).toBe(true);
    expect((compiled.data as { kbId: string }).kbId).toBe("experience");
    expect((await runtime.wiki.getPage("exp-page"))?.kbId).toBe("experience");
    const compiledDefault = await exec("awiki_compile", {
      docId: bId,
      chunkIds: [0],
      summary: "默认写入页面",
      targetPageId: "ops-page",
    });
    expect((compiledDefault.data as { kbId: string }).kbId).toBe("ops");
    expect((await runtime.wiki.getPage("ops-page"))?.kbId).toBe("ops");
    const badCompileKb = await exec("awiki_compile", {
      docId: bId,
      chunkIds: [0],
      targetPageId: "bad-kb-page",
      kb: "ghost",
    });
    expect(badCompileKb.ok).toBe(false);
    expect(badCompileKb.code).toBe("AW_BAD_REQUEST");

    // memory_save / memory_search 归属与过滤
    const saved = await exec("awiki_memory_save", {
      content: "我们决定把跨项目复盘经验长期保留在经验知识库中。",
      kb: "experience",
    });
    expect(saved.ok).toBe(true);
    const savedPageId = (saved.data as { pageId: string }).pageId;
    expect((saved.data as { kbId: string }).kbId).toBe("experience");
    expect((await runtime.wiki.getPage(savedPageId))?.kbId).toBe("experience");
    expect(savedPageId).toBe("daily-experience-2026-12-20");

    // 旧版通用库编年史页面存在时，defaultWrite=ops 的缺省保存仍写入运维库限定页面
    const legacyGeneral = await exec("awiki_memory_save", {
      content: "通用库历史编年史记录。",
      kb: "general",
    });
    expect(legacyGeneral.ok).toBe(true);
    expect((legacyGeneral.data as { pageId: string }).pageId).toBe("daily-2026-12-20");
    const defaultSave = await exec("awiki_memory_save", {
      content: "默认写入运维库，不应混入通用库历史日页。",
    });
    expect(defaultSave.ok).toBe(true);
    expect((defaultSave.data as { pageId: string }).pageId).toBe("daily-ops-2026-12-20");
    expect((defaultSave.data as { kbId: string }).kbId).toBe("ops");
    expect((await runtime.wiki.getPage("daily-2026-12-20"))?.body).not.toContain("默认写入运维库");
    expect((await runtime.wiki.getPage("daily-ops-2026-12-20"))?.kbId).toBe("ops");

    const mExp = await exec("awiki_memory_search", {
      query: "经验页面",
      topK: 5,
      kb: "experience",
    });
    expect(mExp.ok).toBe(true);
    const mExpItems = (mExp.data as { items: Array<{ pageId: string; kbId?: string }> }).items;
    expect(mExpItems.some((i) => i.pageId === "exp-page" && i.kbId === "experience")).toBe(true);
    const mProj = await exec("awiki_memory_search", { query: "经验页面", topK: 5, kb: "project" });
    expect(
      (mProj.data as { items: Array<{ pageId: string }> }).items.some(
        (i) => i.pageId === "exp-page",
      ),
    ).toBe(false);
    const badMemKb = await exec("awiki_memory_search", { query: "经验", kb: "ghost" });
    expect(badMemKb.ok).toBe(false);
    expect(badMemKb.code).toBe("AW_BAD_REQUEST");

    // 追加并迁移页面知识库
    const movedPage = await exec("awiki_memory_save", {
      content: "补充：该结论已迁移到项目知识库。",
      target: "page",
      pageId: "exp-page",
      kb: "project",
    });
    expect(movedPage.ok).toBe(true);
    expect((await runtime.wiki.getPage("exp-page"))?.kbId).toBe("project");

    // status 工具与只读 Web status / search?kb=
    const status = await exec("awiki_status", {});
    expect(status.ok).toBe(true);
    const kbSummaries = (
      status.data as { knowledgeBases: Array<{ id: string; documents: number; pages: number }> }
    ).knowledgeBases;
    expect(kbSummaries.map((k) => k.id)).toEqual(["general", "experience", "project", "ops"]);
    expect(kbSummaries.find((k) => k.id === "experience")?.documents).toBe(2);
    expect(kbSummaries.find((k) => k.id === "project")?.documents).toBe(1);
    expect(kbSummaries.find((k) => k.id === "ops")?.pages).toBe(2);
    expect(kbSummaries.find((k) => k.id === "general")?.documents).toBe(8);
    expect(
      (status.data as { knowledgeBaseConfig: { defaultWrite: string; recallScope: string[] } })
        .knowledgeBaseConfig,
    ).toEqual({ defaultWrite: "ops", recallScope: ["experience"] });

    const route = routes[0]!;
    const headers = { host: "localhost:3080" };
    const rStatus = await callRoute(route, {
      method: "GET",
      url: "/api/anic-wiki/status",
      headers,
    });
    expect(rStatus.status).toBe(200);
    const statusBody = JSON.parse(rStatus.body) as {
      knowledgeBases: Array<{ id: string; label: string }>;
      knowledgeBaseConfig: { defaultWrite: string; recallScope: string[] };
    };
    expect(statusBody.knowledgeBases.map((k) => k.id)).toEqual([
      "general",
      "experience",
      "project",
      "ops",
    ]);
    expect(statusBody.knowledgeBases[3]?.label).toBe("运维库");
    expect(statusBody.knowledgeBaseConfig).toEqual({
      defaultWrite: "ops",
      recallScope: ["experience"],
    });

    const q = encodeURIComponent("共享词");
    const rExp = await callRoute(route, {
      method: "GET",
      url: `/api/anic-wiki/search?q=${q}&limit=10&kb=experience`,
      headers,
    });
    expect(rExp.status).toBe(200);
    const expSearch = JSON.parse(rExp.body) as { items: Array<{ docId: string }> };
    expect(expSearch.items.length).toBeGreaterThan(0);
    expect(expSearch.items.some((i) => i.docId === (impC.data as { docId: string }).docId)).toBe(
      false,
    );
    const rAllSearch = await callRoute(route, {
      method: "GET",
      url: `/api/anic-wiki/search?q=${q}&limit=10&kb=all`,
      headers,
    });
    expect(rAllSearch.status).toBe(200);
    const allSearch = JSON.parse(rAllSearch.body) as { items: Array<{ docId: string }> };
    expect(new Set(allSearch.items.map((i) => i.docId)).has(bId)).toBe(true);
    const rBadKb = await callRoute(route, {
      method: "GET",
      url: `/api/anic-wiki/search?q=${q}&kb=ghost`,
      headers,
    });
    expect(rBadKb.status).toBe(400);
    expect(JSON.parse(rBadKb.body)).toEqual({ error: "unknown_kb" });
  }, 30000);

  it("routes session auto-capture to live defaultWrite KB and enforces target captureMode", async () => {
    const dir = await makeTemp();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    let kbValue = {
      defaultWrite: "ops",
      custom: [{ id: "ops", label: "运维库", description: "值班与发布", captureMode: "off" }],
    };
    const rawConfig = {
      get knowledgeBases() {
        return { get: () => kbValue };
      },
    };
    const { ctx, handlers } = makeFakeCtx();
    const records: Array<Record<string, unknown>> = [];
    const handle = await createRuntime(ctx, rawConfig, {
      now: () => new Date("2026-12-20T08:00:00.000Z"),
      env,
      cwd: dir,
      idSeed: "capture-kb",
      saveSessionRecord: async (_session, type, data) => {
        if (type.includes("capture-decision")) records.push(data);
        return true;
      },
    });
    handles.push(handle);
    const { runtime } = handle;
    const onEvent = handlers.get("session/event");
    expect(onEvent).toBeDefined();
    const fireTurn = (sessionId: string, turn: number, userText: string): void => {
      onEvent!(
        {
          type: "turn/end",
          data: { reason: "completed", userText, assistantText: "已记录该结论。" },
          session: { id: sessionId },
          seq: turn,
          turn,
        },
        undefined,
      );
    };

    // captureMode=off：目标库不参与自动捕获队列，记录跳过原因与归属库
    fireTurn("sess-off", 1, "我们决定记住这个设计结论：运维知识库只允许手动写入。");
    await handle.session.flush();
    expect(records.some((r) => r.reason === "skipped:kb_capture_off" && r.kbId === "ops")).toBe(
      true,
    );
    expect((await runtime.proposals.listAll()).filter((p) => p.origin === "capture")).toHaveLength(
      0,
    );

    // 热更新捕获模式后：自动捕获生成归属 ops 的提案，审批提交后页面落在 ops
    kbValue = {
      defaultWrite: "ops",
      custom: [{ id: "ops", label: "运维库", description: "值班与发布", captureMode: "proposal" }],
    };
    fireTurn("sess-on", 1, "我们决定把双平面架构的运维发布流程记录为长期方案。");
    let captureProposal: Awaited<ReturnType<typeof runtime.proposals.listAll>>[number] | undefined;
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline) {
      captureProposal = (await runtime.proposals.listAll()).find((p) => p.origin === "capture");
      if (captureProposal?.status === "committed") break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(captureProposal?.status).toBe("committed");
    expect(captureProposal?.kbId).toBe("ops");
    expect(captureProposal?.patch.kbId).toBe("ops");
    expect(captureProposal?.targetPageId).toBe("daily-ops-2026-12-20");
    const daily = await runtime.wiki.getPage(captureProposal!.targetPageId);
    expect(daily?.kbId).toBe("ops");
    expect(daily?.body).toContain("双平面架构");
    expect(records.some((r) => r.outcome === "queued" && r.kbId === "ops")).toBe(true);
  }, 30000);
});
