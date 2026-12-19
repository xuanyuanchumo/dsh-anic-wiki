/**
 * 配置 Schema 与 fail-soft 规范化（配置键 SSOT）。
 * 职责：Schemastery Config（全部叶子 volatile）+ normalizeConfig 非法值回默认。
 * 边界：不读环境变量（路径解析在 host 层）；不访问文件系统。
 * 失败模式：Schema 构建失败降级为空 schema；非法输入回默认并记入 degraded。
 * 质量属性：MNT-01、COMPAT-02、SEC-02。
 */
import Schema from "@deepseek-ai/schemastery";
import {
  DEFAULT_BUDGET,
  DEFAULT_DEADLINE_MS,
  DEFAULT_SNAPSHOT_MAX_TOKENS,
  MAX_SOURCE_BYTES,
  OBS_RETENTION_DAYS,
  ROUTE_PREFIX,
  UI_MAX_SEARCH_RESULTS,
  UI_REFRESH_INTERVAL_MS,
} from "./contracts/constants";

export interface AnicWikiConfig {
  evidence: { maxSourceBytes: number; vector: { enabled: boolean } };
  compilation: {
    autoCapture: { mode: "off" | "proposal" };
    llm: { enabled: boolean };
  };
  recall: {
    enabled: boolean;
    route: "auto" | "evidence" | "wiki" | "both";
    deadlineMs: number;
    maxTokens: number;
    evidenceMaxTokens: number;
    wikiMaxTokens: number;
    topK: number;
    wikiTopK: number;
    snapshotMaxTokens: number;
  };
  governance: { approvalRequired: boolean };
  observability: { enabled: boolean; retentionDays: number; sessionRecords: boolean };
  audit: { enabled: boolean };
  ui: {
    enabled: boolean;
    routePrefix: string;
    maxSearchResults: number;
    refreshIntervalMs: number;
  };
  compat: { legacyToolNames: boolean };
}

export const DEFAULT_CONFIG: AnicWikiConfig = {
  evidence: { maxSourceBytes: MAX_SOURCE_BYTES, vector: { enabled: false } },
  compilation: { autoCapture: { mode: "proposal" }, llm: { enabled: false } },
  recall: {
    enabled: true,
    route: "auto",
    deadlineMs: DEFAULT_DEADLINE_MS,
    maxTokens: DEFAULT_BUDGET.max,
    evidenceMaxTokens: DEFAULT_BUDGET.evidenceMax,
    wikiMaxTokens: DEFAULT_BUDGET.wikiMax,
    topK: 5,
    wikiTopK: 3,
    snapshotMaxTokens: DEFAULT_SNAPSHOT_MAX_TOKENS,
  },
  governance: { approvalRequired: true },
  observability: { enabled: true, retentionDays: OBS_RETENTION_DAYS, sessionRecords: true },
  audit: { enabled: false },
  ui: {
    enabled: true,
    routePrefix: ROUTE_PREFIX,
    maxSearchResults: UI_MAX_SEARCH_RESULTS,
    refreshIntervalMs: UI_REFRESH_INTERVAL_MS,
  },
  compat: { legacyToolNames: false },
};

function buildSchema(): unknown {
  return Schema.object({
    evidence: Schema.object({
      maxSourceBytes: Schema.number()
        .default(MAX_SOURCE_BYTES)
        .volatile()
        .description("单文档导入上限（字节）"),
      vector: Schema.object({
        enabled: Schema.boolean().default(false).volatile().description("启用可选向量 lane"),
      }).default({}),
    }).default({}),
    compilation: Schema.object({
      autoCapture: Schema.object({
        mode: Schema.union(["off", "proposal"]).default("proposal").description("自动捕获模式"),
      }).default({}),
      llm: Schema.object({
        enabled: Schema.boolean().default(false).volatile().description("启用宿主 LLM 增强编译"),
      }).default({}),
    }).default({}),
    recall: Schema.object({
      enabled: Schema.boolean().default(true).volatile().description("启用逐轮自动召回"),
      route: Schema.union(["auto", "evidence", "wiki", "both"])
        .default("auto")
        .description("召回路由"),
      deadlineMs: Schema.number()
        .default(DEFAULT_DEADLINE_MS)
        .volatile()
        .description("pre-step 硬截止毫秒"),
      maxTokens: Schema.number()
        .default(DEFAULT_BUDGET.max)
        .volatile()
        .description("单轮注入总预算"),
      evidenceMaxTokens: Schema.number()
        .default(DEFAULT_BUDGET.evidenceMax)
        .volatile()
        .description("证据预算"),
      wikiMaxTokens: Schema.number()
        .default(DEFAULT_BUDGET.wikiMax)
        .volatile()
        .description("Wiki 预算"),
      topK: Schema.number().default(5).volatile().description("证据候选条数"),
      wikiTopK: Schema.number().default(3).volatile().description("Wiki 候选条数"),
      snapshotMaxTokens: Schema.number()
        .default(DEFAULT_SNAPSHOT_MAX_TOKENS)
        .volatile()
        .description("慢快照预算"),
    }).default({}),
    governance: Schema.object({
      approvalRequired: Schema.boolean()
        .default(true)
        .volatile()
        .description("Vault 写入必须审批；设为 false 会被拒绝并降级为 true"),
    }).default({}),
    observability: Schema.object({
      enabled: Schema.boolean().default(true).volatile().description("本地观测事件与统计"),
      retentionDays: Schema.number().default(OBS_RETENTION_DAYS).volatile().description("留存天数"),
      sessionRecords: Schema.boolean().default(true).volatile().description("写会话插件记录"),
    }).default({}),
    audit: Schema.object({
      enabled: Schema.boolean().default(false).volatile().description("审计增强"),
    }).default({}),
    ui: Schema.object({
      enabled: Schema.boolean().default(true).description("注册只读工作台路由"),
      routePrefix: Schema.string().default(ROUTE_PREFIX).description("只读 API 前缀"),
      maxSearchResults: Schema.number().default(UI_MAX_SEARCH_RESULTS).description("UI 检索上限"),
      refreshIntervalMs: Schema.number().default(UI_REFRESH_INTERVAL_MS).description("UI 刷新间隔"),
    })
      .default({})
      .volatile(),
    compat: Schema.object({
      legacyToolNames: Schema.boolean().default(false).description("注册旧工具名别名（重载生效）"),
    }).default({}),
  });
}

let schemaDegraded = false;
let Config: unknown;
try {
  Config = buildSchema();
} catch {
  schemaDegraded = true;
  try {
    Config = Schema.object({});
  } catch {
    Config = {};
  }
}
export { Config };

export function schemaState(): { degraded: boolean } {
  return { degraded: schemaDegraded };
}

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** 解包 DSH Schemastery volatile 引用（.get()）；普通值原样返回。 */
function unwrap(v: unknown): unknown {
  let cur = v;
  for (let i = 0; i < 4; i++) {
    if (cur === null || (typeof cur !== "object" && typeof cur !== "function")) break;
    const get = (cur as { get?: unknown }).get;
    if (typeof get !== "function") break;
    try {
      cur = (get as () => unknown).call(cur);
    } catch {
      return undefined;
    }
  }
  return cur;
}

function obj(v: unknown): Record<string, unknown> {
  const u = unwrap(v);
  return isObj(u) ? u : {};
}

function num(
  v: unknown,
  fallback: number,
  min: number,
  max: number,
  degraded: string[],
  key: string,
): number {
  const value = unwrap(v);
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    degraded.push(`config:${key}`);
    return fallback;
  }
  return Math.floor(value);
}

function bool(v: unknown, fallback: boolean, degraded: string[], key: string): boolean {
  const value = unwrap(v);
  if (value === undefined) return fallback;
  if (typeof value !== "boolean") {
    degraded.push(`config:${key}`);
    return fallback;
  }
  return value;
}

/** 非法字段回默认；不抛异常。兼容 DSH volatile 引用与普通配置对象。 */
export function normalizeConfig(input: unknown): { cfg: AnicWikiConfig; degraded: string[] } {
  const degraded: string[] = [];
  const raw = obj(input);
  const evidence = obj(raw.evidence);
  const vector = obj(evidence.vector);
  const compilation = obj(raw.compilation);
  const autoCapture = obj(compilation.autoCapture);
  const llm = obj(compilation.llm);
  const recall = obj(raw.recall);
  const governance = obj(raw.governance);
  const observability = obj(raw.observability);
  const audit = obj(raw.audit);
  const ui = obj(raw.ui);
  const compat = obj(raw.compat);
  const route = unwrap(recall.route);
  const validRoute =
    route === "auto" || route === "evidence" || route === "wiki" || route === "both";
  if (route !== undefined && !validRoute) degraded.push("config:recall.route");
  const rawCaptureMode = unwrap(autoCapture.mode);
  const captureMode =
    rawCaptureMode === "off" || rawCaptureMode === "proposal" ? rawCaptureMode : "proposal";
  if (rawCaptureMode !== undefined && rawCaptureMode !== "off" && rawCaptureMode !== "proposal") {
    degraded.push("config:compilation.autoCapture.mode");
  }
  const rawRoutePrefix = unwrap(ui.routePrefix);
  let routePrefix =
    typeof rawRoutePrefix === "string" && /^\/[a-z0-9/_-]+$/i.test(rawRoutePrefix)
      ? rawRoutePrefix
      : ROUTE_PREFIX;
  if (rawRoutePrefix !== undefined && routePrefix !== rawRoutePrefix)
    degraded.push("config:ui.routePrefix");
  routePrefix = routePrefix.replace(/\/+$/, "");
  const cfg: AnicWikiConfig = {
    evidence: {
      maxSourceBytes: num(
        evidence.maxSourceBytes,
        MAX_SOURCE_BYTES,
        1024,
        64 * 1024 * 1024,
        degraded,
        "evidence.maxSourceBytes",
      ),
      vector: { enabled: bool(vector.enabled, false, degraded, "evidence.vector.enabled") },
    },
    compilation: {
      autoCapture: { mode: captureMode },
      llm: { enabled: bool(llm.enabled, false, degraded, "compilation.llm.enabled") },
    },
    recall: {
      enabled: bool(recall.enabled, true, degraded, "recall.enabled"),
      route: validRoute ? (route as AnicWikiConfig["recall"]["route"]) : "auto",
      deadlineMs: num(
        recall.deadlineMs,
        DEFAULT_DEADLINE_MS,
        5,
        5000,
        degraded,
        "recall.deadlineMs",
      ),
      maxTokens: num(recall.maxTokens, DEFAULT_BUDGET.max, 64, 32000, degraded, "recall.maxTokens"),
      evidenceMaxTokens: num(
        recall.evidenceMaxTokens,
        DEFAULT_BUDGET.evidenceMax,
        32,
        32000,
        degraded,
        "recall.evidenceMaxTokens",
      ),
      wikiMaxTokens: num(
        recall.wikiMaxTokens,
        DEFAULT_BUDGET.wikiMax,
        32,
        32000,
        degraded,
        "recall.wikiMaxTokens",
      ),
      topK: num(recall.topK, 5, 1, 10, degraded, "recall.topK"),
      wikiTopK: num(recall.wikiTopK, 3, 1, 10, degraded, "recall.wikiTopK"),
      snapshotMaxTokens: num(
        recall.snapshotMaxTokens,
        DEFAULT_SNAPSHOT_MAX_TOKENS,
        32,
        2000,
        degraded,
        "recall.snapshotMaxTokens",
      ),
    },
    governance: {
      approvalRequired: (() => {
        const requested = bool(
          governance.approvalRequired,
          true,
          degraded,
          "governance.approvalRequired",
        );
        if (!requested) {
          // SEC-04：禁止无审批写 Vault，显式拒绝关闭并标记降级。
          degraded.push("config:governance.approvalRequired");
          return true;
        }
        return requested;
      })(),
    },
    observability: {
      enabled: bool(observability.enabled, true, degraded, "observability.enabled"),
      retentionDays: num(
        observability.retentionDays,
        OBS_RETENTION_DAYS,
        1,
        365,
        degraded,
        "observability.retentionDays",
      ),
      sessionRecords: bool(
        observability.sessionRecords,
        true,
        degraded,
        "observability.sessionRecords",
      ),
    },
    audit: { enabled: bool(audit.enabled, false, degraded, "audit.enabled") },
    ui: {
      enabled: bool(ui.enabled, true, degraded, "ui.enabled"),
      routePrefix,
      maxSearchResults: num(
        ui.maxSearchResults,
        UI_MAX_SEARCH_RESULTS,
        1,
        UI_MAX_SEARCH_RESULTS,
        degraded,
        "ui.maxSearchResults",
      ),
      refreshIntervalMs: num(
        ui.refreshIntervalMs,
        UI_REFRESH_INTERVAL_MS,
        500,
        60000,
        degraded,
        "ui.refreshIntervalMs",
      ),
    },
    compat: {
      legacyToolNames: bool(compat.legacyToolNames, false, degraded, "compat.legacyToolNames"),
    },
  };
  return { cfg, degraded: Array.from(new Set(degraded)) };
}

export interface LiveConfig {
  config: AnicWikiConfig;
  degraded: () => string[];
}

/** 构建按次读取 volatile 引用的配置视图，供宿主设置页热更新即时生效。 */
export function createLiveConfig(input: unknown): LiveConfig {
  const read = (): { cfg: AnicWikiConfig; degraded: string[] } => normalizeConfig(input);
  const first = read();
  const view: Record<string, unknown> = {};
  for (const key of Object.keys(first.cfg)) {
    Object.defineProperty(view, key, {
      enumerable: true,
      get: () => read().cfg[key as keyof AnicWikiConfig],
    });
  }
  return { config: view as unknown as AnicWikiConfig, degraded: () => read().degraded };
}
