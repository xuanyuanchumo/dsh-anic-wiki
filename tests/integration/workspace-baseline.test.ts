/**
 * 工作区事实基线与健康巡检集成测试：workspaceBaseline 扫描→证据→编译→审批提交，变更后重编译，lint 输出巡检建议。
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
  let approvalCalls = 0;
  const services: Record<string, unknown> = {
    tools: {
      register: (tool: ToolDefinition) => {
        tools.set(tool.name, tool);
        return () => tools.delete(tool.name);
      },
    },
    approval: {
      request: async () => {
        approvalCalls += 1;
        return "approved";
      },
    },
  };
  const ctx = {
    logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }),
    get: (name: string) => services[name],
    on: () => () => undefined,
    effect: (fn: () => unknown) => fn(),
  };
  return { ctx, tools, approvalCalls: () => approvalCalls };
}

afterEach(async () => {
  for (const h of handles.splice(0)) await h.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0))
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

describe("workspace baseline + health inspection", () => {
  it("scans workspace, imports evidence, compiles via approval, detects changes and reports health", async () => {
    const dir = await makeTemp("anic-wiki-wb-");
    const ws = path.join(dir, "workspace");
    await fs.mkdir(path.join(ws, "docs"), { recursive: true });
    await fs.writeFile(
      path.join(ws, "package.json"),
      JSON.stringify({
        name: "demo-ws",
        version: "1.2.3",
        description: "Demo workspace for baseline",
        scripts: { build: "tsc -b", test: "vitest run" },
        dependencies: { react: "^18.0.0" },
        devDependencies: { typescript: "^5.0.0" },
      }),
    );
    await fs.writeFile(
      path.join(ws, "README.md"),
      "# Demo Workspace\n\n负责演示工作区基线。\n\n## 用法\n",
    );
    await fs.writeFile(path.join(ws, "AGENTS.md"), "# Agent Guide\n\n遵循仓库约定。\n");
    await fs.writeFile(path.join(ws, "docs", "overview.md"), "# Overview\n");
    await fs.writeFile(path.join(ws, "docs", "notes.txt"), "not markdown");

    const { ctx, tools, approvalCalls } = makeCtx();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    let nowMs = Date.parse("2026-12-20T08:00:00.000Z");
    const handle = await createRuntime(
      ctx,
      { ui: { enabled: false }, observability: { enabled: false } },
      { now: () => new Date(nowMs), env, cwd: ws, idSeed: "wb" },
    );
    handles.push(handle);
    const exec = async (name: string, args: unknown) => {
      const tool = tools.get(name);
      expect(tool, name).toBeDefined();
      return tool!.execute(args, {}, {});
    };

    const initialLint = await exec("awiki_lint", {});
    expect((initialLint.data as Record<string, any>).health.baselineDrift).toMatchObject({
      state: "not_imported",
      affectedPageIds: [],
    });
    expect(initialLint.text).toContain("工作区基线尚未导入");

    const first = await exec("awiki_compile", { workspaceBaseline: true });
    expect(first.ok).toBe(true);
    const data = first.data as Record<string, any>;
    expect(data.committed).toBe(true);
    expect(data.kbId).toBe("project");
    expect(data.workspaceBaseline.unchanged).toBe(false);
    expect(data.workspaceBaseline.scannedFiles).toEqual(
      expect.arrayContaining(["package.json", "README.md", "AGENTS.md", "docs/overview.md"]),
    );
    expect(data.workspaceBaseline.scannedFiles).not.toContain("docs/notes.txt");
    const hash1 = data.workspaceBaseline.workspaceHash as string;
    expect(hash1).toMatch(/^[a-f0-9]{64}$/);
    const firstPageId = data.pageId as string;
    expect(data.workspaceBaseline.changed).toBeUndefined();
    expect(approvalCalls()).toBeGreaterThanOrEqual(1);

    const doc = await handle.runtime.index.getDocument(data.workspaceBaseline.docId);
    expect(doc?.sourceType).toBe("workspace_scan");
    expect(doc?.sourceMeta?.workspaceHash).toBe(hash1);
    expect(doc?.sourcePath).toBe(`workspace:${data.workspaceBaseline.docId}`);
    expect(doc?.sourcePath).not.toContain(dir);

    // 未变化时（即使时钟推进使 capturedAt 变化）复用 unchanged 计划并保留旧元数据，仍可成功编译
    nowMs += 60_000;
    const second = await exec("awiki_compile", { workspaceBaseline: true });
    expect(second.ok).toBe(true);
    const secondData = second.data as Record<string, any>;
    expect(secondData.workspaceBaseline.unchanged).toBe(true);
    expect(secondData.workspaceBaseline.capturedAt).toBe(data.workspaceBaseline.capturedAt);

    // 修改 README 后哈希变化并触发证据替换
    await fs.writeFile(path.join(ws, "README.md"), "# Demo Workspace\n\n新增架构章节。\n");
    const third = await exec("awiki_compile", { workspaceBaseline: true });
    expect(third.ok).toBe(true);
    const thirdData = third.data as Record<string, any>;
    expect(thirdData.workspaceBaseline.unchanged).toBe(false);
    expect(thirdData.workspaceBaseline.workspaceHash).not.toBe(hash1);
    expect(thirdData.workspaceBaseline.changed).toBe(true);
    expect(thirdData.workspaceBaseline.affectedPageIds).toContain(firstPageId);
    expect(third.text).toContain("工作区基线已变化");

    // 重编译后基线一致；再次修改工作区但未重编译时 lint 报告漂移与受影响页面
    const lintSynced = await exec("awiki_lint", {});
    expect((lintSynced.data as Record<string, any>).health.baselineDrift).toMatchObject({
      state: "unchanged",
      affectedPageIds: [],
    });
    await fs.writeFile(path.join(ws, "README.md"), "# Demo Workspace\n\n新增发布章节。\n");
    const drifted = await exec("awiki_lint", {});
    expect((drifted.data as Record<string, any>).health.baselineDrift).toMatchObject({
      state: "changed",
      affectedPageIds: expect.arrayContaining([firstPageId]),
    });
    expect(drifted.text).toContain("工作区基线漂移");

    // 与显式来源互斥
    const conflict = await exec("awiki_compile", { workspaceBaseline: true, summary: "x" });
    expect(conflict.ok).toBe(false);
    expect(conflict.code).toBe("AW_BAD_REQUEST");

    // 健康巡检：project 库基线页面缺 appliesTo → 巡检建议（不改变 lint ok 判定）
    const lint = await exec("awiki_lint", {});
    const lintData = lint.data as Record<string, any>;
    expect(lintData.health.missingApplicability.length).toBeGreaterThanOrEqual(1);
    expect(lintData.health.summary.missingApplicability).toBeGreaterThanOrEqual(1);
    expect(lint.text).toContain("健康巡检建议");
  }, 30_000);
});
