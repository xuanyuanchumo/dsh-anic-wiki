/** 假 harness 全链路离线冒烟：从 dist/host.js 激活，导入→检索→读取→状态→召回注入→只读路由→命令→卸载。 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { callRoute, loadHost, makeFakeCtx } from "./harness.mjs";
import { finish, fail, ok, readJson } from "./lib.mjs";

const EXPECTED_VERSION = readJson("package.json").version;
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-smoke-"));
const home = path.join(tmp, "home");
const dshHome = path.join(tmp, "dsh");
const savedEnv = { ANIC_WIKI_HOME: process.env.ANIC_WIKI_HOME, DSH_HOME: process.env.DSH_HOME };
process.env.ANIC_WIKI_HOME = home;
process.env.DSH_HOME = dshHome;

let handle;
try {
  const mod = await loadHost();
  const { ctx, state } = makeFakeCtx();
  handle = await mod.apply(ctx, { observability: { enabled: false }, ui: { enabled: true } });
  if (typeof handle !== "function") throw new Error("apply did not return cleanup effect");
  if (state.tools.size !== 12) fail(`expected 12 tools, got ${state.tools.size}`);
  if (state.routes.length !== 1 || state.routes[0].path !== "/api/anic-wiki") {
    fail(`expected one UI route /api/anic-wiki, got ${state.routes.map((r) => r.path).join(",")}`);
  }
  if (!state.handlers.get("agent/pre-step")?.length) fail("pre-step handler not registered");
  if (!state.handlers.get("session/event")?.length) fail("session/event handler not registered");
  if (typeof state.systemPromptText !== "function") fail("systemPrompt context not registered");

  const sample = [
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
  const srcDir = path.join(home, "docs");
  await fs.mkdir(srcDir, { recursive: true });
  const srcFile = path.join(srcDir, "sample.md");
  await fs.writeFile(srcFile, sample, "utf8");

  const callTool = async (name, args) => {
    const tool = state.tools.get(name);
    if (!tool) throw new Error(`missing tool ${name}`);
    return tool.execute(args);
  };
  const imp = await callTool("awiki_import", { path: srcFile });
  if (!imp.ok) throw new Error(`import failed: ${imp.text}`);
  ok("awiki_import ok");

  const search = await callTool("awiki_search", { query: "证据检索", topK: 3 });
  if (!search.ok || !search.data?.items?.length) throw new Error(`search failed: ${search.text}`);
  const hit = search.data.items[0];
  ok(`awiki_search hits=${search.data.items.length} first=${hit.docId}#${hit.chunkId}`);

  const read = await callTool("awiki_read", {
    docId: hit.docId,
    chunkId: hit.chunkId,
    maxChars: 200,
  });
  if (!read.ok) throw new Error(`read failed: ${read.text}`);
  ok("awiki_read ok");

  const status = await callTool("awiki_status", {});
  if (!status.ok || status.data?.version !== EXPECTED_VERSION)
    throw new Error(`status failed: ${status.text}`);
  if (status.data?.evidence?.chunks < 1) throw new Error("status chunks < 1");
  ok(`awiki_status chunks=${status.data.evidence.chunks} backend=${status.data.evidence.backend}`);

  const storage = await callTool("awiki_storage", { action: "status" });
  if (!storage.ok) throw new Error(`storage status failed: ${storage.text}`);
  if (storage.data?.mode !== "local") throw new Error("storage status mode != local");
  if (status.data?.storage?.mode !== "local") throw new Error("StatusDto.storage missing");
  ok(`awiki_storage mode=${storage.data.mode} snapshot=${storage.data.snapshotPolicy}`);

  const proposals = await callTool("awiki_proposal", {});
  if (!proposals.ok || proposals.data?.total !== 0) {
    throw new Error(`proposal list failed: ${proposals.text}`);
  }
  ok("awiki_proposal list ok");

  const userMsg = { role: "user", content: "原文出处 证据检索 的预算是什么？" };
  const next = async () => ({ kind: "enter", messages: [userMsg] });
  let decision = { kind: "enter", messages: [userMsg] };
  for (const handler of state.handlers.get("agent/pre-step") ?? []) {
    const out = await handler({ sessionId: "smoke-1", turn: 1, messages: [userMsg] }, next);
    if (out && typeof out === "object" && "kind" in out) decision = out;
  }
  if (decision.messages.length !== 2) throw new Error("pre-step recall did not inject message");
  ok("pre-step recall injected");

  const route = state.routes[0];
  const statusRes = await callRoute(route, {
    method: "GET",
    url: "/api/anic-wiki/status",
    headers: {},
  });
  if (statusRes.status !== 200) fail(`GET status ${statusRes.status}`);
  const parsed = JSON.parse(statusRes.body);
  if (parsed.version !== EXPECTED_VERSION) fail("UI status DTO version mismatch");
  if (statusRes.headers["cache-control"] !== "no-store") fail("missing no-store header");
  const postRes = await callRoute(route, {
    method: "POST",
    url: "/api/anic-wiki/status",
    headers: {},
  });
  if (postRes.status !== 405) fail(`POST status expected 405, got ${postRes.status}`);
  const searchRes = await callRoute(route, {
    method: "GET",
    url: "/api/anic-wiki/search?q=%E8%AF%81%E6%8D%AE%E6%A3%80%E7%B4%A2&limit=3",
    headers: {},
  });
  if (searchRes.status !== 200 || !JSON.parse(searchRes.body).items?.length) {
    fail(`UI search failed: ${searchRes.status} ${searchRes.body.slice(0, 120)}`);
  }
  ok("read-only UI routes ok (GET 200, POST 405)");

  const cmd = state.commands.get("awiki-status") ?? state.commands.get("/awiki-status");
  if (!cmd) fail("command /awiki-status not registered");
  else {
    const out = await cmd.handler({});
    if (out?.kind !== "success" || !String(out.text).includes("host:")) {
      fail(`/awiki-status unexpected: ${JSON.stringify(out)}`);
    } else ok("/awiki-status command ok");
  }

  await handle();
  handle = undefined;
  const after = [...state.tools.keys()].length;
  if (after !== 0) fail(`dispose left ${after} tools registered`);
  ok("dispose cleanup ok");
} catch (err) {
  fail(`smoke threw: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}`);
} finally {
  if (typeof handle === "function") await handle().catch(() => undefined);
  if (savedEnv.ANIC_WIKI_HOME === undefined) delete process.env.ANIC_WIKI_HOME;
  else process.env.ANIC_WIKI_HOME = savedEnv.ANIC_WIKI_HOME;
  if (savedEnv.DSH_HOME === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = savedEnv.DSH_HOME;
  await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
}
finish("smoke");
