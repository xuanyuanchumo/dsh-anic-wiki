/**
 * 会话工作区根集成测试：同一运行期 cwd 下，不同 session header.cwd 驱动基线扫描、相对路径导入与 lint 漂移。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import type { ToolDefinition } from "../../src/tools/types";

const tempDirs: string[] = [];
const handles: RuntimeHandle[] = [];

async function makeTemp(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeCtx() {
  const tools = new Map<string, ToolDefinition>();
  const services: Record<string, unknown> = {
    tools: {
      register: (tool: ToolDefinition) => {
        tools.set(tool.name, tool);
        return () => tools.delete(tool.name);
      },
    },
    approval: { request: async () => "approved" },
  };
  const ctx = {
    logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }),
    get: (name: string) => services[name],
    on: () => () => undefined,
    effect: (fn: () => unknown) => fn(),
  };
  return { ctx, tools };
}

afterEach(async () => {
  for (const h of handles.splice(0)) await h.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("session-aware workspace root", () => {
  it("routes workspaceBaseline, relative import and lint drift to exec.agent.session.header.cwd", async () => {
    const dir = await makeTemp("anic-wiki-sws-");
    const runtimeCwd = path.join(dir, "runtime-ws");
    const sessionWs = path.join(dir, "session-ws");
    for (const ws of [runtimeCwd, sessionWs]) await fs.mkdir(ws, { recursive: true });
    await fs.writeFile(
      path.join(runtimeCwd, "package.json"),
      JSON.stringify({ name: "runtime-ws", version: "1.0.0" }),
    );
    await fs.writeFile(path.join(runtimeCwd, "README.md"), "# Runtime Workspace\n\n默认工作区。\n");
    await fs.writeFile(path.join(runtimeCwd, "note.md"), "runtime-note 默认工作区相对路径笔记\n");
    await fs.writeFile(
      path.join(sessionWs, "package.json"),
      JSON.stringify({ name: "session-ws", version: "2.0.0" }),
    );
    await fs.writeFile(
      path.join(sessionWs, "README.md"),
      "# Session Workspace\n\n会话工作区事实基线。\n",
    );
    await fs.writeFile(path.join(sessionWs, "note.md"), "session-note 会话工作区相对路径笔记\n");

    const { ctx, tools } = makeCtx();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    const handle = await createRuntime(
      ctx,
      { ui: { enabled: false }, observability: { enabled: false } },
      { now: () => new Date("2026-12-21T08:00:00.000Z"), env, cwd: runtimeCwd, idSeed: "sws" },
    );
    handles.push(handle);
    const execTool = async (name: string, args: unknown, exec?: unknown) => {
      const tool = tools.get(name);
      expect(tool, name).toBeDefined();
      return tool!.execute(args, exec ?? {}, {});
    };
    const sessionExec = { agent: { session: { header: { cwd: sessionWs } } }, name: "t" };

    // 1) 基线扫描命中会话工作区而非运行期 cwd
    const compiled = await execTool("awiki_compile", { workspaceBaseline: true }, sessionExec);
    expect(compiled.ok).toBe(true);
    const compiledData = compiled.data as Record<string, any>;
    expect(compiledData.workspaceBaseline).toMatchObject({
      workspaceSource: "session",
      workspaceName: "session-ws",
      scannedFiles: expect.arrayContaining(["package.json", "README.md"]),
    });
    expect(compiledData.workspaceBaseline.scannedFiles).not.toContain("note.md");
    const baselineDoc = await handle.runtime.index.getDocument(
      compiledData.workspaceBaseline.docId,
    );
    expect(baselineDoc?.sourceMeta?.workspaceName).toBe("session-ws");
    expect(baselineDoc?.sourcePath).not.toContain(dir);

    // 2) 相对路径导入按会话工作区解析；无 exec 时回退运行时 cwd
    const imported = await execTool("awiki_import", { path: "note.md" }, sessionExec);
    expect(imported.ok).toBe(true);
    const importedDocId = (imported.data as Record<string, any>).docId as string;
    const importedDoc = await handle.runtime.index.getDocument(importedDocId);
    expect(importedDoc?.sourcePath).toBe(await fs.realpath(path.join(sessionWs, "note.md")));
    const readSession = await execTool("awiki_read", { docId: importedDocId });
    expect(readSession.text).toContain("session-note");
    expect(readSession.text).not.toContain("runtime-note");

    const fallbackImport = await execTool("awiki_import", { path: "note.md" });
    expect(fallbackImport.ok).toBe(true);
    const fallbackDocId = (fallbackImport.data as Record<string, any>).docId as string;
    expect(fallbackDocId).not.toBe(importedDocId);
    const fallbackDoc = await handle.runtime.index.getDocument(fallbackDocId);
    expect(fallbackDoc?.sourcePath).toBe(await fs.realpath(path.join(runtimeCwd, "note.md")));
    const readFallback = await execTool("awiki_read", { docId: fallbackDocId });
    expect(readFallback.text).toContain("runtime-note");

    // 3) 会话工作区 README 变化后，带会话 exec 的 lint 报告 changed；无 exec 回退运行时 cwd 报告未导入
    await fs.writeFile(
      path.join(sessionWs, "README.md"),
      "# Session Workspace\n\n新增架构章节。\n",
    );
    const drift = await execTool("awiki_lint", {}, sessionExec);
    const driftData = drift.data as Record<string, any>;
    expect(driftData.health.baselineDrift).toMatchObject({
      state: "changed",
      workspaceName: "session-ws",
      affectedPageIds: expect.arrayContaining([compiledData.pageId]),
    });
    expect(drift.text).toContain("工作区基线漂移");

    const fallbackLint = await execTool("awiki_lint", {});
    expect((fallbackLint.data as Record<string, any>).health.baselineDrift).toMatchObject({
      state: "not_imported",
      affectedPageIds: [],
    });

    // 4) 非法/不存在的会话 cwd 静默回退默认 cwd，不阻断工具
    const badExec = { agent: { session: { header: { cwd: path.join(dir, "missing") } } } };
    const resolvedBad = await handle.runtime.resolveWorkspaceDir(badExec);
    expect(resolvedBad).toEqual({ dir: path.resolve(runtimeCwd), source: "default" });
  }, 30_000);
});
