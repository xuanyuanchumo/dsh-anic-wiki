/**
 * 设置页表单纯模型：把 SettingsConfigDto 投影为可编辑草稿，并计算最小差异 patch。
 * 边界：纯函数；不访问 DOM/网络/React；与服务端 validateSettingsPatch 同边界。
 * 质量属性：FR-31、MNT-01、SEC-06。
 */
import type {
  CaptureModeSetting,
  RecallRouteSetting,
  SettingsConfigDto,
  SettingsDto,
  SettingsPatchDto,
} from "../shared/dto";
import {
  MAX_CUSTOM_KNOWLEDGE_BASES,
  type KnowledgeBaseCustomConfig,
} from "../shared/knowledge-bases";
import { validateCustomKnowledgeBaseList } from "../shared/kb-validation";
import {
  buildStorageSettingsPatch,
  storageDraftFromConfig,
  type StorageDraft,
} from "./settings-storage-form";

export interface SettingsDraft {
  defaultWrite: string;
  recallScopeAll: boolean;
  recallScope: string[];
  custom: KnowledgeBaseCustomConfig[];
  autoCaptureMode: CaptureModeSetting;
  llmEnabled: boolean;
  recallEnabled: boolean;
  recallRoute: RecallRouteSetting;
  topK: number;
  wikiTopK: number;
  proposalRetentionDays: number;
  proposalMaxCount: number;
  observabilityEnabled: boolean;
  observabilityRetentionDays: number;
  sessionRecords: boolean;
  maxSearchResults: number;
  refreshIntervalMs: number;
  storage: StorageDraft;
}

export type DraftPatchResult =
  | { ok: true; patch: SettingsPatchDto }
  | { ok: false; reason: string };

/** 自定义知识库严格校验 reason 到用户可读文案的映射（设置表单与新增条目共用）。 */
export const CUSTOM_KB_ERROR_TEXT: Readonly<Record<string, string>> = {
  not_array: "自定义知识库列表格式无效",
  not_object: "自定义知识库条目格式无效",
  unknown_field: "自定义知识库包含未知字段",
  too_many: `自定义知识库最多 ${MAX_CUSTOM_KNOWLEDGE_BASES} 个`,
  invalid_id: "知识库 ID 需为 2–32 位小写 kebab-case（小写字母开头，仅含 a-z、0-9、-）",
  builtin_id: "不能与内置知识库 ID 重名（general / experience / project）",
  duplicate_id: "知识库 ID 不能重复",
  invalid_label: "名称需为 1–40 个字符且不含控制字符",
  invalid_description: "用途说明不能超过 200 个字符且不含控制字符",
  invalid_capture_mode: "捕获模式仅支持 proposal 或 off",
};

export function customKnowledgeBaseErrorText(reason: string): string {
  return CUSTOM_KB_ERROR_TEXT[reason] ?? "自定义知识库配置无效";
}

function customFromConfig(cfg: SettingsConfigDto): KnowledgeBaseCustomConfig[] {
  return cfg.knowledgeBases.items
    .filter((item) => !item.builtin)
    .map((item) => ({
      id: item.id,
      label: item.label,
      description: item.description ?? "",
      captureMode: item.captureMode,
    }));
}

export function draftFromSettingsConfig(cfg: SettingsConfigDto): SettingsDraft {
  return {
    defaultWrite: cfg.knowledgeBases.defaultWrite,
    recallScopeAll: cfg.knowledgeBases.recallScope.length === 0,
    recallScope: [...cfg.knowledgeBases.recallScope],
    custom: customFromConfig(cfg),
    autoCaptureMode: cfg.compilation.autoCaptureMode,
    llmEnabled: cfg.compilation.llmEnabled,
    recallEnabled: cfg.recall.enabled,
    recallRoute: cfg.recall.route,
    topK: cfg.recall.topK,
    wikiTopK: cfg.recall.wikiTopK,
    proposalRetentionDays: cfg.governance.proposalRetentionDays,
    proposalMaxCount: cfg.governance.proposalMaxCount,
    observabilityEnabled: cfg.observability.enabled,
    observabilityRetentionDays: cfg.observability.retentionDays,
    sessionRecords: cfg.audit.sessionRecords,
    maxSearchResults: cfg.ui.maxSearchResults,
    refreshIntervalMs: cfg.ui.refreshIntervalMs,
    storage: storageDraftFromConfig(cfg.storage),
  };
}

function intInRange(value: number, min: number, max: number): boolean {
  return Number.isInteger(value) && value >= min && value <= max;
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  return sa.size === sb.size && [...sa].every((item) => sb.has(item));
}

/** 计算最小差异 patch；返回空 patch 表示没有改动，格式/范围错误给出可读原因。 */
export function buildSettingsPatch(draft: SettingsDraft, cfg: SettingsConfigDto): DraftPatchResult {
  const parsedCustom = validateCustomKnowledgeBaseList(draft.custom);
  if (!parsedCustom.ok) {
    return { ok: false, reason: customKnowledgeBaseErrorText(parsedCustom.reason) };
  }
  const nextCustom = parsedCustom.value;
  const baseCustom = customFromConfig(cfg);
  const builtinIds = cfg.knowledgeBases.items.filter((item) => item.builtin).map((item) => item.id);
  const knownIds = [...builtinIds, ...nextCustom.map((item) => item.id)];
  if (!knownIds.includes(draft.defaultWrite))
    return { ok: false, reason: "默认写入知识库不在注册表中" };
  if (!draft.recallScopeAll) {
    if (draft.recallScope.length === 0) {
      return { ok: false, reason: "关闭“全部知识库”后至少选择一个召回知识库" };
    }
    if (draft.recallScope.some((id) => !knownIds.includes(id))) {
      return { ok: false, reason: "召回范围包含未知知识库" };
    }
  }
  if (!intInRange(draft.topK, 1, 10)) return { ok: false, reason: "证据候选条数需为 1–10 的整数" };
  if (!intInRange(draft.wikiTopK, 1, 10))
    return { ok: false, reason: "Wiki 候选条数需为 1–10 的整数" };
  if (!intInRange(draft.proposalRetentionDays, 1, 365)) {
    return { ok: false, reason: "提案留存天数需为 1–365 的整数" };
  }
  if (!intInRange(draft.proposalMaxCount, 1, 500)) {
    return { ok: false, reason: "提案上限需为 1–500 的整数" };
  }
  if (!intInRange(draft.observabilityRetentionDays, 1, 365)) {
    return { ok: false, reason: "观测留存天数需为 1–365 的整数" };
  }
  if (!intInRange(draft.maxSearchResults, 1, 10)) {
    return { ok: false, reason: "UI 检索上限需为 1–10 的整数" };
  }
  const refreshOk =
    Number.isInteger(draft.refreshIntervalMs) &&
    (draft.refreshIntervalMs === 0 ||
      (draft.refreshIntervalMs >= 500 && draft.refreshIntervalMs <= 60_000));
  if (!refreshOk) return { ok: false, reason: "刷新间隔需为 0（禁用）或 500–60000 的整数（毫秒）" };

  const patch: SettingsPatchDto = {};
  const kbOut: NonNullable<SettingsPatchDto["knowledgeBases"]> = {};
  if (JSON.stringify(nextCustom) !== JSON.stringify(baseCustom)) kbOut.custom = nextCustom;
  if (draft.defaultWrite !== cfg.knowledgeBases.defaultWrite)
    kbOut.defaultWrite = draft.defaultWrite;
  const nextScope = draft.recallScopeAll
    ? []
    : knownIds.filter((id) => draft.recallScope.includes(id));
  if (
    nextScope.length !== cfg.knowledgeBases.recallScope.length ||
    !sameSet(nextScope, cfg.knowledgeBases.recallScope)
  ) {
    kbOut.recallScope = nextScope;
  }
  if (Object.keys(kbOut).length > 0) patch.knowledgeBases = kbOut;

  const compOut: NonNullable<SettingsPatchDto["compilation"]> = {};
  if (draft.autoCaptureMode !== cfg.compilation.autoCaptureMode) {
    compOut.autoCapture = { mode: draft.autoCaptureMode };
  }
  if (draft.llmEnabled !== cfg.compilation.llmEnabled) compOut.llm = { enabled: draft.llmEnabled };
  if (Object.keys(compOut).length > 0) patch.compilation = compOut;

  const recallOut: NonNullable<SettingsPatchDto["recall"]> = {};
  if (draft.recallEnabled !== cfg.recall.enabled) recallOut.enabled = draft.recallEnabled;
  if (draft.recallRoute !== cfg.recall.route) recallOut.route = draft.recallRoute;
  if (draft.topK !== cfg.recall.topK) recallOut.topK = draft.topK;
  if (draft.wikiTopK !== cfg.recall.wikiTopK) recallOut.wikiTopK = draft.wikiTopK;
  if (Object.keys(recallOut).length > 0) patch.recall = recallOut;

  const govOut: NonNullable<SettingsPatchDto["governance"]> = {};
  if (draft.proposalRetentionDays !== cfg.governance.proposalRetentionDays) {
    govOut.proposalRetentionDays = draft.proposalRetentionDays;
  }
  if (draft.proposalMaxCount !== cfg.governance.proposalMaxCount) {
    govOut.proposalMaxCount = draft.proposalMaxCount;
  }
  if (Object.keys(govOut).length > 0) patch.governance = govOut;

  const obsOut: NonNullable<SettingsPatchDto["observability"]> = {};
  if (draft.observabilityEnabled !== cfg.observability.enabled) {
    obsOut.enabled = draft.observabilityEnabled;
  }
  if (draft.observabilityRetentionDays !== cfg.observability.retentionDays) {
    obsOut.retentionDays = draft.observabilityRetentionDays;
  }
  if (Object.keys(obsOut).length > 0) patch.observability = obsOut;

  if (draft.sessionRecords !== cfg.audit.sessionRecords) {
    patch.audit = { sessionRecords: draft.sessionRecords };
  }

  const uiOut: NonNullable<SettingsPatchDto["ui"]> = {};
  if (draft.maxSearchResults !== cfg.ui.maxSearchResults) {
    uiOut.maxSearchResults = draft.maxSearchResults;
  }
  if (draft.refreshIntervalMs !== cfg.ui.refreshIntervalMs) {
    uiOut.refreshIntervalMs = draft.refreshIntervalMs;
  }
  if (Object.keys(uiOut).length > 0) patch.ui = uiOut;

  if (cfg.storage) {
    const storageParsed = buildStorageSettingsPatch(draft.storage, cfg.storage);
    if (!storageParsed.ok) return { ok: false, reason: storageParsed.reason };
    if (storageParsed.patch) patch.storage = storageParsed.patch;
  }

  if (Object.keys(patch).length === 0) return { ok: false, reason: "没有未保存的配置修改" };
  return { ok: true, patch };
}

/**
 * 模型选择值编码：用 JSON 二元组避免 ID 中斜杠/冒号/换行/空白与 HTML option 值规范化冲突，
 * 也避免构建期对模板字符串的文本改写影响编码结果。
 */
export function encodeModelOption(provider: string, model: string): string {
  return JSON.stringify([provider, model]);
}

export function decodeModelOption(value: string): { provider: string; model: string } | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      Array.isArray(parsed) &&
      parsed.length === 2 &&
      typeof parsed[0] === "string" &&
      typeof parsed[1] === "string" &&
      parsed[0].length > 0 &&
      parsed[1].length > 0
    ) {
      return { provider: parsed[0], model: parsed[1] };
    }
  } catch {
    return null;
  }
  return null;
}

/** 从 SettingsDto 取得当前模型编码；未配置时返回空字符串。 */
export function currentModelOption(settings: SettingsDto): string {
  const cur = settings.model.current;
  return cur ? encodeModelOption(cur.provider, cur.model) : "";
}

/** 查找所选模型的推理强度列表与默认值。 */
export function modelChoices(
  settings: SettingsDto,
  optionValue: string,
): { efforts: Array<{ id: string; name: string }>; defaultEffort?: string } {
  const decoded = decodeModelOption(optionValue);
  if (!decoded) return { efforts: [] };
  const model = settings.model.groups
    .find((group) => group.id === decoded.provider)
    ?.models.find((item) => item.id === decoded.model);
  if (!model) return { efforts: [] };
  return {
    efforts: model.reasoningEfforts,
    ...(model.defaultReasoningEffort !== undefined
      ? { defaultEffort: model.defaultReasoningEffort }
      : {}),
  };
}
