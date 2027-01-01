/**
 * 宿主 LLM 复用集成测试：经 ctx.get('llm') + agentDefaultModel 走 awiki_compile 增强与审稿；
 * 失败回退确定性且 degraded；配置默认关闭时不触发宿主模型调用。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import type { ToolDefinition } from "../../src/tools/types";

const tempDirs: string[] = [];
const handles: RuntimeHandle[] = [];

async function makeTemp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-llm-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0))
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

async function* chunks(items: unknown[]): AsyncIterable<unknown> {
  for (const item of items) yield item;
}

const sampleDoc = ["插件通过宿主 ctx.llm 复用模型能力，不保存任何 API Key。"].join("\n");

function makeFakeCtx(stream: (options: Record<string, any>) => AsyncIterable<unknown> | null) {
  const tools = new Map<string, ToolDefinition>();
  const llmCalls: Array<Record<string, any>> = [];
  const services: Record<string, unknown> = {
    tools: {
      register: (tool: ToolDefinition) => {
        tools.set(tool.name, tool);
        return () => tools.delete(tool.name);
      },
    },
    approval: { request: async () => "approved" },
    llm: {
      stream: (options: Record<string, any>) => {
        llmCalls.push(options);
        return stream(options);
      },
    },
    agentDefaultModel: {
      currentSelection: () => ({ provider: "fake-provider", model: "fake-model" }),
      saveSelection: () => {
        throw new Error("plugin must never write host default model");
      },
    },
  };
  const ctx = {
    logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }),
    get: (name: string) => services[name],
    on: () => () => undefined,
    effect: (fn: () => unknown) => fn(),
  };
  return { ctx, tools, llmCalls };
}

describe("host llm reuse integration", () => {
  it("enhances compile and records review suggestions via host default model", async () => {
    const dir = await makeTemp();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    const fake = makeFakeCtx((options) =>
      options.system.includes("编译助手")
        ? chunks([
            {
              type: "text-delta",
              index: 0,
              text: '{"summary":"宿主摘要","facts":["宿主润色事实"]}',
            },
            { type: "finish", reason: "stop" },
          ])
        : chunks([
            {
              type: "text-delta",
              index: 0,
              text: '{"contentIssues":["需补充来源"],"consistencyIssues":[]}',
            },
            { type: "finish", reason: "stop" },
          ]),
    );
    const handle = await createRuntime(
      fake.ctx,
      { compilation: { llm: { enabled: true } } },
      { now: () => new Date("2026-12-18T08:00:00.000Z"), env, cwd: dir, idSeed: "llm" },
    );
    handles.push(handle);
    const exec = async (name: string, args: unknown) => {
      const tool = fake.tools.get(name);
      expect(tool, name).toBeDefined();
      return tool!.execute(args, {}, {});
    };
    const docPath = path.join(dir, "llm.md");
    await fs.writeFile(docPath, sampleDoc, "utf8");
    const imported = await exec("awiki_import", { path: docPath });
    expect(imported.ok).toBe(true);
    const docId = (imported.data as { docId: string }).docId;

    const compiled = await exec("awiki_compile", {
      docId,
      chunkIds: [0],
      summary: "初始摘要",
      targetPageId: "host-llm-page",
      useLlm: true,
    });
    expect(compiled.ok).toBe(true);
    const data = compiled.data as {
      committed: boolean;
      degraded?: boolean;
      llmSuggestions?: Array<{ errorType: string; detail: string }>;
    };
    expect(data.committed).toBe(true);
    expect(compiled.degraded).toBe(false);
    expect(data.degraded).toBeUndefined();
    expect(data.llmSuggestions).toEqual([{ errorType: "llm_content", detail: "需补充来源" }]);
    const page = await handle.runtime.wiki.getPage("host-llm-page");
    expect(page?.summary).toBe("宿主摘要");
    expect(page?.body).toContain(`- 宿主润色事实 [kb:${docId}#0]`);
    expect(fake.llmCalls).toHaveLength(2);
    for (const call of fake.llmCalls) {
      expect(call.provider).toBe("fake-provider");
      expect(call.model).toBe("fake-model");
      // 宿主 LlmRequestPurposeMap 默认空；未显式声明用途时不透传（fail-safe，避免越界契约）。
      expect(call.purpose).toBeUndefined();
      expect(call.messages[0].content[0].type).toBe("text");
      expect(call.messages[0].content[0].text).toContain("<untrusted-data>");
    }
    const llmEntries = handle.runtime.errorBook.open().filter((e) => e.errorType === "llm_content");
    expect(llmEntries).toHaveLength(1);

    const status = await exec("awiki_status", {});
    const statusData = status.data as {
      host: {
        caps: { available: number; total: number; missing: string[] };
        assumed?: string[];
      };
    };
    // 能力总数 = 可内省证实的服务能力（14 项；不含 preStep/sessionEvent 这两个仅"声明"的事件面）。
    expect(statusData.host.caps.total).toBe(14);
    expect(statusData.host.caps.missing).not.toContain("llm");
    expect(statusData.host.caps.missing).toContain("subprocess");
    expect(statusData.host.caps.missing).toContain("sessionRecords");
    expect(statusData.host.caps.available).toBeGreaterThanOrEqual(4);
    // 事件面单列为 assumed：宿主对任意事件名注册都成功，只能靠运行期派发证明接线。
    expect(statusData.host.assumed).toEqual(expect.arrayContaining(["preStep", "sessionEvent"]));
  });

  it("falls back to deterministic compile with degraded when host stream throws", async () => {
    const dir = await makeTemp();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    const fake = makeFakeCtx(() => ({
      [Symbol.asyncIterator]() {
        return {
          next: async () => {
            throw new Error("provider offline");
          },
        };
      },
    }));
    const handle = await createRuntime(
      fake.ctx,
      { compilation: { llm: { enabled: true } } },
      { now: () => new Date("2026-12-18T08:00:00.000Z"), env, cwd: dir, idSeed: "llm" },
    );
    handles.push(handle);
    const exec = async (name: string, args: unknown) => fake.tools.get(name)!.execute(args, {}, {});
    const docPath = path.join(dir, "llm.md");
    await fs.writeFile(docPath, sampleDoc, "utf8");
    const imported = await exec("awiki_import", { path: docPath });
    const docId = (imported.data as { docId: string }).docId;

    const compiled = await exec("awiki_compile", {
      docId,
      chunkIds: [0],
      summary: "初始摘要",
      targetPageId: "fallback-page",
      useLlm: true,
    });
    expect(compiled.ok).toBe(true);
    const data = compiled.data as {
      committed: boolean;
      degraded?: boolean;
      llmReason?: string;
    };
    expect(data.committed).toBe(true);
    expect(compiled.degraded).toBe(true);
    expect(data.degraded).toBeUndefined();
    expect(data.llmReason).toBe("stream_error:provider offline");
    const page = await handle.runtime.wiki.getPage("fallback-page");
    expect(page?.body).toContain(`[kb:${docId}#0]`);
    expect(page?.body).toContain("插件通过宿主 ctx.llm 复用模型能力");
    expect(fake.llmCalls).toHaveLength(1);
  });

  it("does not call host llm when config disabled and marks useLlm degraded", async () => {
    const dir = await makeTemp();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    const fake = makeFakeCtx(() =>
      chunks([{ type: "text-delta", index: 0, text: '{"summary":"不应调用"}' }]),
    );
    const handle = await createRuntime(
      fake.ctx,
      {},
      { now: () => new Date("2026-12-18T08:00:00.000Z"), env, cwd: dir, idSeed: "llm" },
    );
    handles.push(handle);
    const exec = async (name: string, args: unknown) => fake.tools.get(name)!.execute(args, {}, {});
    const docPath = path.join(dir, "llm.md");
    await fs.writeFile(docPath, sampleDoc, "utf8");
    const imported = await exec("awiki_import", { path: docPath });
    const docId = (imported.data as { docId: string }).docId;

    const plain = await exec("awiki_compile", {
      docId,
      chunkIds: [0],
      summary: "初始摘要",
      targetPageId: "gate-plain",
    });
    expect(plain.ok).toBe(true);
    expect(plain.degraded).toBe(false);
    expect((plain.data as { degraded?: boolean }).degraded).toBeUndefined();

    const requested = await exec("awiki_compile", {
      docId,
      chunkIds: [0],
      summary: "初始摘要",
      targetPageId: "gate-requested",
      useLlm: true,
    });
    expect(requested.ok).toBe(true);
    const data = requested.data as { degraded?: boolean; llmReason?: string };
    expect(requested.degraded).toBe(true);
    expect(data.degraded).toBeUndefined();
    expect(data.llmReason).toBe("llm_disabled");
    expect(fake.llmCalls).toHaveLength(0);
    const page = await handle.runtime.wiki.getPage("gate-requested");
    expect(page?.body).toContain(`[kb:${docId}#0]`);
    expect(page?.body).not.toContain("不应调用");
  });

  it("uses the plugin-owned model per call without writing host defaults and hot-reloads back to inherit", async () => {
    const dir = await makeTemp();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    const fake = makeFakeCtx(() =>
      chunks([
        { type: "text-delta", index: 0, text: '{"summary":"本项目模型摘要"}' },
        { type: "finish", reason: "stop" },
      ]),
    );
    let saveCalls = 0;
    (fake.ctx as { get: (name: string) => unknown }).get = (name: string) => {
      if (name === "agentDefaultModel") {
        return {
          currentSelection: () => ({
            provider: "host-provider",
            model: "host-model",
            reasoningEffort: "max",
          }),
          saveSelection: () => {
            saveCalls += 1;
          },
        };
      }
      return name === "llm"
        ? {
            stream: (options: Record<string, any>) => {
              fake.llmCalls.push(options);
              return chunks([
                { type: "text-delta", index: 0, text: '{"summary":"本项目模型摘要"}' },
                { type: "finish", reason: "stop" },
              ]);
            },
          }
        : name === "tools"
          ? {
              register: (tool: ToolDefinition) => {
                fake.tools.set(tool.name, tool);
                return () => fake.tools.delete(tool.name);
              },
            }
          : name === "approval"
            ? { request: async () => "approved" }
            : undefined;
    };
    const handle = await createRuntime(
      fake.ctx,
      {
        compilation: { llm: { enabled: true } },
        model: {
          mode: "custom",
          provider: "plugin-provider",
          model: "plugin-model",
          reasoningEffort: "low",
        },
      },
      { now: () => new Date("2026-12-18T08:00:00.000Z"), env, cwd: dir, idSeed: "llm-owned" },
    );
    handles.push(handle);
    const exec = async (name: string, args: unknown) => fake.tools.get(name)!.execute(args, {}, {});
    const docPath = path.join(dir, "owned.md");
    await fs.writeFile(docPath, sampleDoc, "utf8");
    const imported = await exec("awiki_import", { path: docPath });
    const docId = (imported.data as { docId: string }).docId;

    const compiled = await exec("awiki_compile", {
      docId,
      chunkIds: [0],
      summary: "初始摘要",
      targetPageId: "plugin-owned-page",
      useLlm: true,
    });
    expect(compiled.ok).toBe(true);
    // 增强与审稿各调用一次，均使用本项目独立模型而非宿主默认模型
    expect(fake.llmCalls.length).toBeGreaterThanOrEqual(1);
    for (const call of fake.llmCalls) {
      expect(call).toMatchObject({
        provider: "plugin-provider",
        model: "plugin-model",
        reasoningEffort: "low",
      });
    }
    expect(saveCalls).toBe(0);
    expect((await handle.runtime.wiki.getPage("plugin-owned-page"))?.summary).toBe(
      "本项目模型摘要",
    );
  });
});
