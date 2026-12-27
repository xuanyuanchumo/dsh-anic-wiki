/**
 * 运行期集成测试夹具：临时目录、宿主 ctx mock、路由调用与句柄/临时目录清理。
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { RuntimeHandle } from "../../src/host/runtime";
import type { ToolDefinition } from "../../src/tools/types";
import type { IncomingMessage, ServerResponse } from "node:http";

export const tempDirs: string[] = [];
export const handles: RuntimeHandle[] = [];

export async function makeTemp(): Promise<string> {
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

export function makeFakeCtx() {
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

export const sampleDoc = [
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

export async function callRoute(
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

export async function resetRuntimeHarness(): Promise<void> {
  for (const h of handles.splice(0)) await h.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0))
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
}
