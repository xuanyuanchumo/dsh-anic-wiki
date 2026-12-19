/** 门禁脚本共用假宿主：捕获工具/命令/路由/事件/systenPrompt，供 smoke 与 measure-schemas 使用。 */
import { pathToFileURL } from "node:url";
import { abs } from "./lib.mjs";

export async function loadHost() {
  return import(pathToFileURL(abs("dist/host.js")).href);
}

export function makeFakeCtx(options = {}) {
  const state = {
    tools: new Map(),
    commands: new Map(),
    handlers: new Map(),
    routes: [],
    systemPromptText: null,
    approvalCalls: 0,
    approvalDecision: options.approvalDecision ?? "approved",
    logs: [],
  };
  const services = {
    tools: {
      register: (tool) => {
        state.tools.set(tool.name, tool);
        return () => state.tools.delete(tool.name);
      },
    },
    commands: {
      register: (cmd) => {
        state.commands.set(cmd.name, cmd);
        return () => state.commands.delete(cmd.name);
      },
    },
    approval: {
      request: async () => {
        state.approvalCalls += 1;
        if (state.approvalDecision === null) throw new Error("approval offline");
        return state.approvalDecision;
      },
    },
    systemPrompt: {
      context: (def) => {
        state.systemPromptText =
          typeof def.text === "function" ? def.text : () => String(def.text ?? "");
        return () => {
          state.systemPromptText = null;
        };
      },
    },
    webServer: {
      register: (route) => {
        state.routes.push(route);
        return () => {
          const idx = state.routes.indexOf(route);
          if (idx >= 0) state.routes.splice(idx, 1);
        };
      },
    },
  };
  const logger = {
    info: (m) => state.logs.push(["info", String(m)]),
    warn: (m) => state.logs.push(["warn", String(m)]),
    error: (m) => state.logs.push(["error", String(m)]),
  };
  const ctx = {
    logger: () => logger,
    get: (name) => services[name],
    on: (event, handler) => {
      const list = state.handlers.get(event) ?? [];
      list.push(handler);
      state.handlers.set(event, list);
      return () => {
        const cur = state.handlers.get(event) ?? [];
        const idx = cur.indexOf(handler);
        if (idx >= 0) cur.splice(idx, 1);
      };
    },
    effect: (fn) => fn(),
  };
  return { ctx, state };
}

export async function callRoute(route, req) {
  const headers = {};
  let body = "";
  const res = {
    statusCode: 200,
    setHeader(key, value) {
      headers[key.toLowerCase()] = value;
    },
    end(chunk) {
      body = typeof chunk === "string" ? chunk : chunk ? Buffer.from(chunk).toString("utf8") : "";
    },
  };
  await route.handler(req, res);
  return { status: res.statusCode, headers, body };
}
