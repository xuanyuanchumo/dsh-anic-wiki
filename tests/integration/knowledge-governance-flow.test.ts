/**
 * 知识治理端到端流程：网页导入（宿主可选 web.fetch）→ 来源元数据/类型过滤；
 * 适用性检索（版本软降权、as-of 硬过滤、supersededBy 排除）与错误参数校验。
 */
import { afterEach, afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import { setWebHostResolver } from "../../src/engines/import-web";
import type { ToolDefinition } from "../../src/tools/types";

// 测试用域名（docs.example.com 等）在真实 DNS 下不可解析；注入固定公网解析结果，
// 使 SSRF 的 DNS 结果校验在测试中可确定（受限地址分支由 web-import 单测覆盖）。
beforeAll(() => {
  setWebHostResolver(async () => ["93.184.216.34"]);
});
afterAll(() => {
  setWebHostResolver(undefined);
});

const tempDirs: string[] = [];
const handles: RuntimeHandle[] = [];

async function makeTemp(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeCtx(webFetch?: (request: { url: string }) => Promise<unknown>) {
  const tools = new Map<string, ToolDefinition>();
  const services: Record<string, unknown> = {
    tools: {
      register: (tool: ToolDefinition) => {
        tools.set(tool.name, tool);
        return () => tools.delete(tool.name);
      },
    },
    approval: { request: async () => "approved" },
    ...(webFetch ? { web: { fetch: webFetch } } : {}),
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
  for (const dir of tempDirs.splice(0))
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

describe("knowledge governance flow", () => {
  it("imports web pages via host web.fetch with metadata, sourceType filtering and replace guard", async () => {
    const dir = await makeTemp("anic-wiki-webflow-");
    let pageContent = "<title>官方文档</title><p>Virtual threads Java 21 官方介绍</p>";
    let webCalls = 0;
    const { ctx, tools } = makeCtx(async ({ url }) => {
      webCalls += 1;
      return {
        url,
        statusCode: 200,
        body: { kind: "html", content: pageContent },
        truncated: false,
      };
    });
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    const handle = await createRuntime(
      ctx,
      { ui: { enabled: false }, observability: { enabled: false } },
      { now: () => new Date("2026-12-20T08:00:00.000Z"), env, cwd: dir, idSeed: "webflow" },
    );
    handles.push(handle);
    const exec = async (name: string, args: unknown) => {
      const tool = tools.get(name);
      expect(tool, name).toBeDefined();
      return tool!.execute(args, {}, {});
    };

    const status = await exec("awiki_status", {});
    expect((status.data as any).host.caps.total).toBe(14);
    expect((status.data as any).host.caps.missing).not.toContain("webFetch");

    const imported = await exec("awiki_import", {
      url: "https://docs.example.com/java/virtual-threads",
      kb: "general",
    });
    expect(imported.ok).toBe(true);
    const imp = imported.data as Record<string, any>;
    expect(imp.sourceType).toBe("web");
    expect(imp.outcome).toBe("imported");
    expect(imp.sourceMeta).toMatchObject({
      siteDomain: "docs.example.com",
      pageTitle: "官方文档",
      fetchedAt: "2026-12-20T08:00:00.000Z",
      statusCode: 200,
      contentType: "text/html",
    });
    expect(imp.sourceName).toBe("官方文档 - docs.example.com");

    const webSearch = await exec("awiki_search", {
      query: "Virtual threads Java",
      sourceType: "web",
      kb: "general",
    });
    expect(webSearch.ok).toBe(true);
    expect((webSearch.data as any).items.length).toBeGreaterThanOrEqual(1);
    expect(webSearch.text).toContain("网页 docs.example.com");

    const fileSearch = await exec("awiki_search", {
      query: "Virtual threads Java",
      sourceType: "file",
      kb: "general",
    });
    expect(fileSearch.ok).toBe(true);
    expect((fileSearch.data as any).items).toEqual([]);

    // 私网地址在调用宿主 fetcher 前即被拒绝
    const callsBefore = webCalls;
    const blocked = await exec("awiki_import", { url: "http://127.0.0.1/secret" });
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe("AW_PATH_DENIED");
    expect(webCalls).toBe(callsBefore);

    pageContent = "<title>官方文档</title><p>Virtual threads Java 21 更新版本</p>";
    const conflict = await exec("awiki_import", {
      url: "https://docs.example.com/java/virtual-threads",
      replace: false,
    });
    expect(conflict.ok).toBe(false);
    expect(conflict.code).toBe("AW_BAD_REQUEST");
    const replaced = await exec("awiki_import", {
      url: "https://docs.example.com/java/virtual-threads",
      replace: true,
    });
    expect(replaced.ok).toBe(true);
    expect((replaced.data as any).outcome).toBe("replaced");
    const repeated = await exec("awiki_import", {
      url: "https://docs.example.com/java/virtual-threads",
    });
    expect(repeated.ok).toBe(true);
    expect((repeated.data as any).outcome).toBe("unchanged");

    // url 与 format 互斥；url 与 path 互斥
    const badFormat = await exec("awiki_import", {
      url: "https://docs.example.com/java/virtual-threads",
      format: "md",
    });
    expect(badFormat.ok).toBe(false);
    expect(badFormat.code).toBe("AW_BAD_REQUEST");
    const both = await exec("awiki_import", {
      url: "https://docs.example.com/java/virtual-threads",
      path: path.join(dir, "a.md"),
    });
    expect(both.ok).toBe(false);
    expect(both.code).toBe("AW_BAD_REQUEST");
  }, 30_000);

  it("applies applicability soft penalty, as-of eligibility and superseded filtering in memory search", async () => {
    const dir = await makeTemp("anic-wiki-asof-");
    const doc = path.join(dir, "java-notes.md");
    await fs.writeFile(
      doc,
      "# Java 密封类\n\n密封类允许限制哪些类可以继承，Java 17 正式引入并在 Java 21 继续演进。\n",
    );
    const { ctx, tools } = makeCtx();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    const handle = await createRuntime(
      ctx,
      { ui: { enabled: false }, observability: { enabled: false } },
      { now: () => new Date("2026-12-20T08:00:00.000Z"), env, cwd: dir, idSeed: "asof" },
    );
    handles.push(handle);
    const exec = async (name: string, args: unknown) => {
      const tool = tools.get(name);
      expect(tool, name).toBeDefined();
      return tool!.execute(args, {}, {});
    };

    const imported = await exec("awiki_import", { path: "java-notes.md", kb: "general" });
    expect(imported.ok).toBe(true);
    const docId = (imported.data as any).docId as string;

    const basePage = (targetPageId: string, title: string, extra: Record<string, unknown>) =>
      exec("awiki_compile", {
        docId,
        targetPageId,
        title,
        type: "concept",
        kb: "general",
        ...extra,
      });

    expect(
      (
        await basePage("java-seal-17", "Java 密封类 17", {
          appliesTo: { language: "java", versionRange: ">=17 <21" },
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await basePage("java-seal-21", "Java 密封类 21", {
          appliesTo: { language: "java", versionRange: ">=21" },
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await basePage("java-seal-legacy", "Java 密封类 历史", {
          appliesTo: { language: "java", versionRange: ">=17 <21" },
          validUntil: "2026-06-01",
        })
      ).ok,
    ).toBe(true);
    expect(
      (
        await basePage("java-seal-old", "Java 密封类 旧版", {
          appliesTo: { language: "java", versionRange: ">=17 <21" },
          supersededBy: "java-seal-17",
        })
      ).ok,
    ).toBe(true);

    // 版本 21：21 页优先；17 页保留但被降权并标注原因；legacy/old 硬过滤
    const v21 = await exec("awiki_memory_search", {
      query: "Java 密封类",
      topK: 10,
      includeEvidence: false,
      language: "java",
      version: "21",
    });
    expect(v21.ok).toBe(true);
    const d21 = v21.data as Record<string, any>;
    expect(d21.items[0].pageId).toBe("java-seal-21");
    const hit17 = d21.items.find((it: any) => it.pageId === "java-seal-17");
    expect(hit17).toBeDefined();
    expect(hit17.applicabilityMismatch).toBe(true);
    expect(hit17.applicabilityReasons.join(" ")).toContain("version 21");
    expect(d21.items.map((it: any) => it.pageId)).not.toContain("java-seal-legacy");
    expect(d21.items.map((it: any) => it.pageId)).not.toContain("java-seal-old");
    expect(d21.ineligiblePageIds).toEqual(
      expect.arrayContaining(["java-seal-legacy", "java-seal-old"]),
    );
    expect(d21.queryContext).toEqual({ language: "java", version: "21" });
    expect(v21.text).toContain("适用性提示");
    expect(hit17.score).toBeLessThan(
      d21.items.find((it: any) => it.pageId === "java-seal-21").score,
    );

    // as-of 2026-01-01：legacy 在该时点仍生效
    const past = await exec("awiki_memory_search", {
      query: "Java 密封类",
      topK: 10,
      includeEvidence: false,
      asOf: "2026-01-01",
      language: "java",
      version: "17",
    });
    expect(past.ok).toBe(true);
    const pastData = past.data as Record<string, any>;
    expect(pastData.asOf).toBe("2026-01-01T00:00:00.000Z");
    expect(pastData.items.map((it: any) => it.pageId)).toContain("java-seal-legacy");
    expect(pastData.items.map((it: any) => it.pageId)).not.toContain("java-seal-old");
    expect(pastData.items[0].pageId).toBe("java-seal-17");

    // 显式版本校验与 asOf 校验
    const badVersion = await exec("awiki_memory_search", {
      query: "Java 密封类",
      version: "latest",
    });
    expect(badVersion.ok).toBe(false);
    expect(badVersion.code).toBe("AW_BAD_REQUEST");
    const badAsOf = await exec("awiki_memory_search", {
      query: "Java 密封类",
      asOf: "not-a-date",
    });
    expect(badAsOf.ok).toBe(false);
    expect(badAsOf.code).toBe("AW_BAD_REQUEST");

    // 页面详情投影包含适用性/生命周期字段，供只读 UI 展示
    const page = await handle.runtime.wiki.getPage("java-seal-legacy");
    expect(page?.appliesTo).toEqual({ language: "java", versionRange: ">=17 <21" });
    expect(page?.validUntil).toBe("2026-06-01T00:00:00.000Z");

    // 健康巡检：general 库中同主题标题不一致时无冲突；旧版被 supersededBy 跳过
    const lint = await exec("awiki_lint", {});
    expect(lint.ok).toBe(true);
    const health = (lint.data as any).health;
    expect(health.summary.conflicts).toBe(0);
    expect(health.staleCandidates.map((s: any) => s.pageId)).toContain("java-seal-legacy");
    expect(health.staleCandidates.map((s: any) => s.pageId)).not.toContain("java-seal-old");
  }, 30_000);
});
