/**
 * awiki_compile 集成测试：显式输入校验、docId 单源编译、摘要默认 query 编译与元数据参数闭环。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import type { ToolDefinition } from "../../src/tools/types";

const tempDirs: string[] = [];
const handles: RuntimeHandle[] = [];

async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-compile-"));
  tempDirs.push(dir);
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
  const handle = await createRuntime(
    ctx,
    {},
    {
      now: () => new Date("2026-12-20T08:00:00.000Z"),
      env: {
        ...process.env,
        ANIC_WIKI_HOME: path.join(dir, "home"),
        DSH_HOME: path.join(dir, "dsh"),
      },
      cwd: dir,
      idSeed: "compile",
    },
  );
  handles.push(handle);
  const exec = async (name: string, args: unknown) => {
    const tool = tools.get(name);
    expect(tool, name).toBeDefined();
    return tool!.execute(args, {}, {});
  };
  return { dir, handle, exec };
}

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0))
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

const sampleDoc = [
  "# 部署手册",
  "",
  "## 准备",
  "",
  "部署前先检查运行时版本并记录变更。",
  "",
  "## 执行",
  "",
  "执行分步校验并确认来源哈希一致。",
].join("\n");

describe("awiki_compile closure", () => {
  it("rejects missing sources, orphan chunkIds, over-limit chunks and invalid metadata explicitly", async () => {
    const { exec } = await setup();
    const empty = await exec("awiki_compile", {});
    expect(empty.ok).toBe(false);
    expect((empty as { code?: string }).code).toBe("AW_BAD_REQUEST");
    expect((empty as { text?: string }).text).toContain("至少一个来源");

    const orphan = await exec("awiki_compile", { chunkIds: [0] });
    expect(orphan.ok).toBe(false);
    expect((orphan as { text?: string }).text).toContain("必须同时提供 docId");

    const tooMany = await exec("awiki_compile", {
      docId: "a".repeat(16),
      chunkIds: Array.from({ length: 13 }, (_, i) => i),
    });
    expect(tooMany.ok).toBe(false);
    expect((tooMany as { text?: string }).text).toContain("最多 12 个");

    const emptyChunks = await exec("awiki_compile", { docId: "a".repeat(16), chunkIds: [] });
    expect(emptyChunks.ok).toBe(false);
    expect((emptyChunks as { code?: string }).code).toBe("AW_BAD_REQUEST");
    expect((emptyChunks as { text?: string }).text).toContain("至少包含 1 个片段");

    const badType = await exec("awiki_compile", { summary: "x", type: "nonsense" });
    expect(badType.ok).toBe(false);
    expect((badType as { text?: string }).text).toContain("未知页面类型");

    const badRelated = await exec("awiki_compile", {
      summary: "x",
      relatedPageIds: ["Bad ID!"],
    });
    expect(badRelated.ok).toBe(false);
    expect((badRelated as { text?: string }).text).toContain("relatedPageIds");

    const badAliases = await exec("awiki_compile", {
      summary: "x",
      aliases: Array.from({ length: 21 }, (_, i) => `a${i}`),
    });
    expect(badAliases.ok).toBe(false);
    expect((badAliases as { text?: string }).text).toContain("aliases");
    const badAliasType = await exec("awiki_compile", { summary: "x", tags: "not-array" });
    expect(badAliasType.ok).toBe(false);
    const longAlias = await exec("awiki_compile", { summary: "x", aliases: ["a".repeat(81)] });
    expect(longAlias.ok).toBe(false);
  });

  it("compiles docId-only evidence, summary-only query pages and optional metadata", async () => {
    const { dir, handle, exec } = await setup();
    const docPath = path.join(dir, "deploy.md");
    await fs.writeFile(docPath, sampleDoc, "utf8");
    const imported = await exec("awiki_import", { path: docPath });
    expect(imported.ok).toBe(true);
    const docId = (imported.data as { docId: string }).docId;

    const compiled = await exec("awiki_compile", { docId, targetPageId: "doc-only-page" });
    expect(compiled.ok).toBe(true);
    const data = compiled.data as { committed: boolean; relatedPageIds: string[] };
    expect(data.committed).toBe(true);
    expect(Array.isArray(data.relatedPageIds)).toBe(true);
    const page = await handle.runtime.wiki.getPage("doc-only-page");
    expect(page?.title).toBe("部署手册");
    expect(page?.type).toBe("concept");
    expect(page?.summary).toBe("部署前先检查运行时版本并记录变更。");
    expect(page?.body).toContain("[kb:");
    expect(page?.body).toContain("执行分步校验并确认来源哈希一致。");
    expect(page?.sources[0]).toMatch(/^[a-f0-9]{16}#\d+@[a-f0-9]{16}$/);

    const summaryOnly = await exec("awiki_compile", {
      summary: "独立摘要主题\n第二行说明",
      targetPageId: "summary-only",
    });
    expect(summaryOnly.ok).toBe(true);
    const summaryPage = await handle.runtime.wiki.getPage("summary-only");
    expect(summaryPage?.type).toBe("query");
    expect(summaryPage?.sources).toEqual([]);
    expect(summaryPage?.title).toBe("独立摘要主题");
    expect(summaryPage?.body).toContain("独立摘要主题");

    const meta = await exec("awiki_compile", {
      summary: "元数据摘要",
      targetPageId: "meta-query",
      type: "query",
      title: "自定义标题",
      aliases: ["别名A", "别名A", " "],
      tags: ["标签A"],
      relatedPageIds: ["summary-only"],
    });
    expect(meta.ok).toBe(true);
    expect((meta.data as { relatedPageIds: string[] }).relatedPageIds).toEqual(["summary-only"]);
    const metaPage = await handle.runtime.wiki.getPage("meta-query");
    expect(metaPage?.title).toBe("自定义标题");
    expect(metaPage?.aliases).toEqual(["别名A"]);
    expect(metaPage?.tags).toEqual(["标签A"]);
    expect(metaPage?.body).toContain("[[summary-only]]");
  }, 20000);

  it("rejects missing docId when chunkIds are omitted", async () => {
    const { exec } = await setup();
    const missing = await exec("awiki_compile", { docId: "f".repeat(16) });
    expect(missing.ok).toBe(false);
    expect((missing as { code?: string }).code).toBe("AW_NOT_FOUND");
  });
});
