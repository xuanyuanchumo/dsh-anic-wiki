/**
 * 设置页契约与纯校验（L0）：生效配置投影、白名单 patch 校验、反馈与模型切换入参校验。
 * 职责：Host 写入路由与 Client 表单共用同一套边界，避免双端漂移。
 * 边界：零 Node/DOM 依赖；不访问宿主服务；不保存/回显密钥。
 * 失败模式：非法输入返回 { ok:false, reason }，不抛异常。
 * 质量属性：FR-28、FR-31、SEC-01/03、EXT-01、MNT-01。
 */
import type { AnicWikiConfig } from "../contracts/config";
import type {
  CaptureModeSetting,
  FeedbackRequestDto,
  ModelSwitchRequestDto,
  RecallRouteSetting,
  SettingsConfigDto,
  SettingsPatchDto,
} from "./dto";
import {
  MAX_CUSTOM_KNOWLEDGE_BASES,
  normalizeKnowledgeBaseId,
  type KnowledgeBaseDescriptor,
} from "./knowledge-bases";
import { isValidMaxSearchResults, isValidRefreshIntervalMs } from "./ui-api";

/** 写路由要求的自定义请求头：跨站表单无法携带，配合同源校验抵御 CSRF。 */
export const WRITE_REQUEST_HEADER = "x-anic-wiki-request";
export const WRITE_REQUEST_HEADER_VALUE = "1";
/** JSON 写请求体硬上限（字节）。 */
export const WRITE_BODY_MAX_BYTES = 16 * 1024;
export const MAX_FEEDBACK_TARGET_CHARS = 200;
export const MAX_FEEDBACK_NOTE_CHARS = 500;
export const FEEDBACK_KIND_VALUES = ["wrong", "missing", "stale", "misjudged"] as const;

export type ValidationResult<T> = { ok: true; value: T } | { ok: false; reason: string };

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function ownKeysWithin(raw: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(raw).every((key) => allowed.includes(key));
}

/** 从生效配置与注册表构建设置页需要的安全投影（全部为可序列化原语）。 */
export function buildSettingsConfigDto(
  cfg: AnicWikiConfig,
  descriptors: readonly KnowledgeBaseDescriptor[],
): SettingsConfigDto {
  const known = new Set(descriptors.map((kb) => kb.id));
  const defaultWrite =
    normalizeKnowledgeBaseId(cfg.knowledgeBases.defaultWrite) &&
    known.has(normalizeKnowledgeBaseId(cfg.knowledgeBases.defaultWrite)!)
      ? normalizeKnowledgeBaseId(cfg.knowledgeBases.defaultWrite)!
      : "general";
  const recallScope: string[] = [];
  for (const rawId of cfg.knowledgeBases.recallScope ?? []) {
    const id = normalizeKnowledgeBaseId(rawId);
    if (id && known.has(id) && !recallScope.includes(id)) recallScope.push(id);
  }
  return {
    knowledgeBases: {
      defaultWrite,
      recallScope,
      items: descriptors.map((kb) => ({
        id: kb.id,
        kind: kb.kind,
        label: kb.label,
        builtin: kb.builtin,
        captureMode: kb.captureMode,
      })),
    },
    compilation: {
      autoCaptureMode: cfg.compilation.autoCapture.mode,
      llmEnabled: cfg.compilation.llm.enabled,
    },
    recall: {
      enabled: cfg.recall.enabled,
      route: cfg.recall.route,
      deadlineMs: cfg.recall.deadlineMs,
      maxTokens: cfg.recall.maxTokens,
      evidenceMaxTokens: cfg.recall.evidenceMaxTokens,
      wikiMaxTokens: cfg.recall.wikiMaxTokens,
      topK: cfg.recall.topK,
      wikiTopK: cfg.recall.wikiTopK,
      snapshotMaxTokens: cfg.recall.snapshotMaxTokens,
    },
    governance: {
      approvalRequired: cfg.governance.approvalRequired,
      proposalRetentionDays: cfg.governance.proposalRetentionDays,
      proposalMaxCount: cfg.governance.proposalMaxCount,
    },
    observability: {
      enabled: cfg.observability.enabled,
      retentionDays: cfg.observability.retentionDays,
    },
    audit: { sessionRecords: cfg.audit.sessionRecords },
    ui: {
      enabled: cfg.ui.enabled,
      routePrefix: cfg.ui.routePrefix,
      maxSearchResults: cfg.ui.maxSearchResults,
      refreshIntervalMs: cfg.ui.refreshIntervalMs,
    },
    evidence: {
      maxSourceBytes: cfg.evidence.maxSourceBytes,
      vectorEnabled: cfg.evidence.vector.enabled,
    },
    compat: { legacyToolNames: cfg.compat.legacyToolNames },
  };
}

function isIntInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

/**
 * 校验设置页提交的局部配置 patch：只接受白名单字段，拒绝未知键、空 patch 与越界值。
 * 返回可直接交给宿主 settings.update 的嵌套对象（仅含已提供字段）。
 */
export function validateSettingsPatch(
  raw: unknown,
  knownKbIds: readonly string[],
): ValidationResult<SettingsPatchDto> {
  if (!isObj(raw) || !ownKeysWithin(raw, ["patch", "expectedRevision"])) {
    return { ok: false, reason: "invalid_body" };
  }
  const patchRaw = raw.patch;
  if (!isObj(patchRaw)) return { ok: false, reason: "invalid_patch" };
  if (
    !ownKeysWithin(patchRaw, [
      "knowledgeBases",
      "compilation",
      "recall",
      "governance",
      "observability",
      "audit",
      "ui",
    ])
  ) {
    return { ok: false, reason: "unknown_field" };
  }
  const known = new Set(knownKbIds);
  const patch: SettingsPatchDto = {};
  let fields = 0;

  if (patchRaw.knowledgeBases !== undefined) {
    const kb = patchRaw.knowledgeBases;
    if (!isObj(kb) || !ownKeysWithin(kb, ["defaultWrite", "recallScope"])) {
      return { ok: false, reason: "invalid_knowledge_bases" };
    }
    const out: NonNullable<SettingsPatchDto["knowledgeBases"]> = {};
    if (kb.defaultWrite !== undefined) {
      const id = normalizeKnowledgeBaseId(kb.defaultWrite);
      if (!id || !known.has(id)) return { ok: false, reason: "unknown_kb" };
      out.defaultWrite = id;
      fields += 1;
    }
    if (kb.recallScope !== undefined) {
      if (
        !Array.isArray(kb.recallScope) ||
        kb.recallScope.length > MAX_CUSTOM_KNOWLEDGE_BASES + 3
      ) {
        return { ok: false, reason: "invalid_recall_scope" };
      }
      const scope: string[] = [];
      for (const item of kb.recallScope) {
        const id = normalizeKnowledgeBaseId(item);
        if (!id || !known.has(id)) return { ok: false, reason: "unknown_kb" };
        if (!scope.includes(id)) scope.push(id);
      }
      out.recallScope = scope;
      fields += 1;
    }
    if (Object.keys(out).length > 0) patch.knowledgeBases = out;
  }

  if (patchRaw.compilation !== undefined) {
    const comp = patchRaw.compilation;
    if (!isObj(comp) || !ownKeysWithin(comp, ["autoCapture", "llm"])) {
      return { ok: false, reason: "invalid_compilation" };
    }
    const out: NonNullable<SettingsPatchDto["compilation"]> = {};
    if (comp.autoCapture !== undefined) {
      if (!isObj(comp.autoCapture) || !ownKeysWithin(comp.autoCapture, ["mode"])) {
        return { ok: false, reason: "invalid_auto_capture" };
      }
      const mode = comp.autoCapture.mode;
      if (mode === undefined) {
        /* 未提供即跳过 */
      } else if (mode === "off" || mode === "proposal") {
        out.autoCapture = { mode: mode as CaptureModeSetting };
        fields += 1;
      } else {
        return { ok: false, reason: "invalid_capture_mode" };
      }
    }
    if (comp.llm !== undefined) {
      if (
        !isObj(comp.llm) ||
        !ownKeysWithin(comp.llm, ["enabled"]) ||
        typeof comp.llm.enabled !== "boolean"
      ) {
        return { ok: false, reason: "invalid_llm_enabled" };
      }
      out.llm = { enabled: comp.llm.enabled };
      fields += 1;
    }
    if (Object.keys(out).length > 0) patch.compilation = out;
  }

  if (patchRaw.recall !== undefined) {
    const recall = patchRaw.recall;
    if (!isObj(recall) || !ownKeysWithin(recall, ["enabled", "route", "topK", "wikiTopK"])) {
      return { ok: false, reason: "invalid_recall" };
    }
    const out: NonNullable<SettingsPatchDto["recall"]> = {};
    if (recall.enabled !== undefined) {
      if (typeof recall.enabled !== "boolean")
        return { ok: false, reason: "invalid_recall_enabled" };
      out.enabled = recall.enabled;
      fields += 1;
    }
    if (recall.route !== undefined) {
      const route = recall.route;
      if (route !== "auto" && route !== "evidence" && route !== "wiki" && route !== "both") {
        return { ok: false, reason: "invalid_recall_route" };
      }
      out.route = route as RecallRouteSetting;
      fields += 1;
    }
    if (recall.topK !== undefined) {
      if (!isIntInRange(recall.topK, 1, 10)) return { ok: false, reason: "invalid_top_k" };
      out.topK = recall.topK;
      fields += 1;
    }
    if (recall.wikiTopK !== undefined) {
      if (!isIntInRange(recall.wikiTopK, 1, 10)) return { ok: false, reason: "invalid_wiki_top_k" };
      out.wikiTopK = recall.wikiTopK;
      fields += 1;
    }
    if (Object.keys(out).length > 0) patch.recall = out;
  }

  if (patchRaw.governance !== undefined) {
    const gov = patchRaw.governance;
    if (!isObj(gov) || !ownKeysWithin(gov, ["proposalRetentionDays", "proposalMaxCount"])) {
      return { ok: false, reason: "invalid_governance" };
    }
    const out: NonNullable<SettingsPatchDto["governance"]> = {};
    if (gov.proposalRetentionDays !== undefined) {
      if (!isIntInRange(gov.proposalRetentionDays, 1, 365)) {
        return { ok: false, reason: "invalid_proposal_retention" };
      }
      out.proposalRetentionDays = gov.proposalRetentionDays;
      fields += 1;
    }
    if (gov.proposalMaxCount !== undefined) {
      if (!isIntInRange(gov.proposalMaxCount, 1, 500)) {
        return { ok: false, reason: "invalid_proposal_max" };
      }
      out.proposalMaxCount = gov.proposalMaxCount;
      fields += 1;
    }
    if (Object.keys(out).length > 0) patch.governance = out;
  }

  if (patchRaw.observability !== undefined) {
    const obs = patchRaw.observability;
    if (!isObj(obs) || !ownKeysWithin(obs, ["enabled", "retentionDays"])) {
      return { ok: false, reason: "invalid_observability" };
    }
    const out: NonNullable<SettingsPatchDto["observability"]> = {};
    if (obs.enabled !== undefined) {
      if (typeof obs.enabled !== "boolean")
        return { ok: false, reason: "invalid_observability_enabled" };
      out.enabled = obs.enabled;
      fields += 1;
    }
    if (obs.retentionDays !== undefined) {
      if (!isIntInRange(obs.retentionDays, 1, 365)) {
        return { ok: false, reason: "invalid_observability_retention" };
      }
      out.retentionDays = obs.retentionDays;
      fields += 1;
    }
    if (Object.keys(out).length > 0) patch.observability = out;
  }

  if (patchRaw.audit !== undefined) {
    const audit = patchRaw.audit;
    if (
      !isObj(audit) ||
      !ownKeysWithin(audit, ["sessionRecords"]) ||
      typeof audit.sessionRecords !== "boolean"
    ) {
      return { ok: false, reason: "invalid_audit" };
    }
    patch.audit = { sessionRecords: audit.sessionRecords };
    fields += 1;
  }

  if (patchRaw.ui !== undefined) {
    const ui = patchRaw.ui;
    if (!isObj(ui) || !ownKeysWithin(ui, ["maxSearchResults", "refreshIntervalMs"])) {
      return { ok: false, reason: "invalid_ui" };
    }
    const out: NonNullable<SettingsPatchDto["ui"]> = {};
    if (ui.maxSearchResults !== undefined) {
      if (!isValidMaxSearchResults(ui.maxSearchResults)) {
        return { ok: false, reason: "invalid_max_search_results" };
      }
      out.maxSearchResults = ui.maxSearchResults;
      fields += 1;
    }
    if (ui.refreshIntervalMs !== undefined) {
      if (!isValidRefreshIntervalMs(ui.refreshIntervalMs)) {
        return { ok: false, reason: "invalid_refresh_interval" };
      }
      out.refreshIntervalMs = ui.refreshIntervalMs;
      fields += 1;
    }
    if (Object.keys(out).length > 0) patch.ui = out;
  }

  if (fields === 0) return { ok: false, reason: "empty_patch" };
  return { ok: true, value: patch };
}

/** 目标 ID 禁止任何 C0/DEL 控制字符，防止日志/显示注入。 */
function hasControlChars(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** 校验反馈提交：kind 枚举、targetId 1–200 可见字符、note ≤500 可见字符。 */
export function validateFeedbackRequest(raw: unknown): ValidationResult<FeedbackRequestDto> {
  if (!isObj(raw) || !ownKeysWithin(raw, ["kind", "targetId", "note"])) {
    return { ok: false, reason: "invalid_body" };
  }
  const kind = raw.kind;
  if (typeof kind !== "string" || !(FEEDBACK_KIND_VALUES as readonly string[]).includes(kind)) {
    return { ok: false, reason: "invalid_kind" };
  }
  if (typeof raw.targetId !== "string") return { ok: false, reason: "invalid_target" };
  const targetId = raw.targetId.trim();
  const targetLen = Array.from(targetId).length;
  if (targetLen < 1 || targetLen > MAX_FEEDBACK_TARGET_CHARS || hasControlChars(targetId)) {
    return { ok: false, reason: "invalid_target" };
  }
  let note = "";
  if (raw.note !== undefined) {
    if (typeof raw.note !== "string") return { ok: false, reason: "invalid_note" };
    note = raw.note.trim();
    if (Array.from(note).length > MAX_FEEDBACK_NOTE_CHARS)
      return { ok: false, reason: "note_too_long" };
  }
  return {
    ok: true,
    value: { kind: kind as FeedbackRequestDto["kind"], targetId, ...(note ? { note } : {}) },
  };
}

const MODEL_ID_RE = /^[A-Za-z0-9._:/@+-]{1,128}$/;

/** 校验模型切换入参：provider/model/reasoningEffort 仅接受安全标识字符。 */
export function validateModelSwitchRequest(raw: unknown): ValidationResult<ModelSwitchRequestDto> {
  if (!isObj(raw) || !ownKeysWithin(raw, ["provider", "model", "reasoningEffort"])) {
    return { ok: false, reason: "invalid_body" };
  }
  const { provider, model } = raw;
  if (typeof provider !== "string" || !MODEL_ID_RE.test(provider)) {
    return { ok: false, reason: "invalid_provider" };
  }
  if (typeof model !== "string" || !MODEL_ID_RE.test(model)) {
    return { ok: false, reason: "invalid_model" };
  }
  let reasoningEffort: string | undefined;
  if (raw.reasoningEffort !== undefined) {
    if (typeof raw.reasoningEffort !== "string" || !MODEL_ID_RE.test(raw.reasoningEffort)) {
      return { ok: false, reason: "invalid_reasoning_effort" };
    }
    reasoningEffort = raw.reasoningEffort;
  }
  return {
    ok: true,
    value: { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) },
  };
}
