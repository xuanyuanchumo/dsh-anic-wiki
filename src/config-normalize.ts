/**
 * 配置规范化与 volatile 实时视图（配置键 SSOT 的纯函数部分）。
 * 职责：normalizeConfig 非法值回默认；createLiveConfig 按次解包 volatile 引用。
 * 边界：不读环境变量；不访问文件系统；不构建 Schemastery Schema。
 * 失败模式：非法字段回默认并写入 degraded；不抛异常。
 * 质量属性：MNT-01、COMPAT-02、SEC-02。
 */
import type { AnicWikiConfig } from "./contracts/config";
import {
  DEFAULT_KB_ID,
  buildKnowledgeBaseDescriptors,
  isKnownKnowledgeBaseId,
  normalizeCustomKnowledgeBaseList,
  normalizeKnowledgeBaseId,
  normalizeKnowledgeBaseScope,
} from "./shared/knowledge-bases";
import {
  isValidMaxSearchResults,
  isValidRefreshIntervalMs,
  normalizeRoutePrefix,
} from "./shared/ui-api";
import { normalizeStorageConfig } from "./shared/storage-config";
import { normalizeModelConfig } from "./shared/model-config";
import {
  DEFAULT_BUDGET,
  DEFAULT_DEADLINE_MS,
  DEFAULT_SNAPSHOT_MAX_TOKENS,
  MAX_SOURCE_BYTES,
  OBS_RETENTION_DAYS,
  PROPOSAL_MAX,
  PROPOSAL_TTL_DAYS,
  ROUTE_PREFIX,
  UI_MAX_SEARCH_RESULTS,
  UI_REFRESH_INTERVAL_MS,
} from "./contracts/constants";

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
  const knowledgeBases = obj(raw.knowledgeBases);
  const compilation = obj(raw.compilation);
  const autoCapture = obj(compilation.autoCapture);
  const llm = obj(compilation.llm);
  const recall = obj(raw.recall);
  const governance = obj(raw.governance);
  const observability = obj(raw.observability);
  const audit = obj(raw.audit);
  const ui = obj(raw.ui);
  const compat = obj(raw.compat);
  const modelParsed = normalizeModelConfig(raw.model);
  for (const reason of modelParsed.degraded) degraded.push(reason);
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
  const normalizedRoutePrefix = normalizeRoutePrefix(rawRoutePrefix);
  if (
    rawRoutePrefix !== undefined &&
    (normalizedRoutePrefix === undefined || normalizedRoutePrefix !== rawRoutePrefix)
  ) {
    degraded.push("config:ui.routePrefix");
  }
  const routePrefix = normalizedRoutePrefix ?? ROUTE_PREFIX;
  const rawRefreshInterval = unwrap(ui.refreshIntervalMs);
  const refreshIntervalMs = isValidRefreshIntervalMs(rawRefreshInterval)
    ? rawRefreshInterval
    : UI_REFRESH_INTERVAL_MS;
  if (rawRefreshInterval !== undefined && !isValidRefreshIntervalMs(rawRefreshInterval)) {
    degraded.push("config:ui.refreshIntervalMs");
  }
  const rawMaxSearchResults = unwrap(ui.maxSearchResults);
  const maxSearchResults = isValidMaxSearchResults(rawMaxSearchResults)
    ? rawMaxSearchResults
    : UI_MAX_SEARCH_RESULTS;
  if (rawMaxSearchResults !== undefined && !isValidMaxSearchResults(rawMaxSearchResults)) {
    degraded.push("config:ui.maxSearchResults");
  }
  const customParsed = normalizeCustomKnowledgeBaseList(unwrap(knowledgeBases.custom));
  if (customParsed.degraded) degraded.push("config:knowledgeBases.custom");
  const kbDescriptors = buildKnowledgeBaseDescriptors(customParsed.items);
  const rawDefaultWrite = unwrap(knowledgeBases.defaultWrite);
  const defaultWriteId = normalizeKnowledgeBaseId(rawDefaultWrite);
  const defaultWrite =
    defaultWriteId && isKnownKnowledgeBaseId(kbDescriptors, defaultWriteId)
      ? defaultWriteId
      : DEFAULT_KB_ID;
  if (
    rawDefaultWrite !== undefined &&
    (!defaultWriteId || !isKnownKnowledgeBaseId(kbDescriptors, defaultWriteId))
  ) {
    degraded.push("config:knowledgeBases.defaultWrite");
  }
  const rawRecallScope = unwrap(knowledgeBases.recallScope);
  const recallScopeParsed = normalizeKnowledgeBaseScope(rawRecallScope, kbDescriptors);
  if (recallScopeParsed.degraded) degraded.push("config:knowledgeBases.recallScope");
  const storage = normalizeStorageConfig(obj(raw.storage), degraded);
  const cfg: AnicWikiConfig = {
    storage,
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
    model: modelParsed.value,
    knowledgeBases: {
      defaultWrite,
      recallScope: recallScopeParsed.kbIds,
      custom: customParsed.items,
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
      proposalRetentionDays: num(
        governance.proposalRetentionDays,
        PROPOSAL_TTL_DAYS,
        1,
        365,
        degraded,
        "governance.proposalRetentionDays",
      ),
      proposalMaxCount: num(
        governance.proposalMaxCount,
        PROPOSAL_MAX,
        1,
        500,
        degraded,
        "governance.proposalMaxCount",
      ),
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
    },
    audit: {
      sessionRecords: bool(
        audit.sessionRecords !== undefined ? audit.sessionRecords : observability.sessionRecords,
        true,
        degraded,
        "audit.sessionRecords",
      ),
    },
    ui: {
      enabled: bool(ui.enabled, true, degraded, "ui.enabled"),
      routePrefix,
      maxSearchResults,
      refreshIntervalMs,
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
