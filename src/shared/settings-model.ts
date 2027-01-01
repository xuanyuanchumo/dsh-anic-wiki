/**
 * 本项目模型配置的纯校验与一致性比较（L0，从 settings.ts 拆出以遵守单文件行数门禁）。
 * 边界：零 Node/DOM 依赖；不访问宿主服务；不读写凭据；绝不触碰宿主默认模型。
 * 质量属性：FR-31、FR-77、SEC-03、MNT-01。
 */
import type { ModelSwitchRequestDto, SettingsPatchDto } from "./dto";
import { MODEL_ID_RE, MODEL_MODES, normalizeModelConfig } from "./model-config";

export type ModelValidationResult<T> = { ok: true; value: T } | { ok: false; reason: string };

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function ownKeysWithin(raw: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(raw).every((key) => allowed.includes(key));
}

/**
 * 校验设置 patch 中的 `model` 子字段：
 * - `{ mode: "inherit" }`：恢复跟随宿主默认模型（不接受其他字段）；
 * - `{ mode: "custom"|省略, provider, model, reasoningEffort? }`：本项目独立模型配置。
 */
export function validateModelPatch(
  rawModel: unknown,
): ModelValidationResult<NonNullable<SettingsPatchDto["model"]>> {
  if (
    !isObj(rawModel) ||
    !ownKeysWithin(rawModel, ["mode", "provider", "model", "reasoningEffort"])
  ) {
    return { ok: false, reason: "invalid_model" };
  }
  if (rawModel.mode === "inherit") {
    if (
      rawModel.provider !== undefined ||
      rawModel.model !== undefined ||
      rawModel.reasoningEffort !== undefined
    ) {
      return { ok: false, reason: "invalid_model" };
    }
    return { ok: true, value: { mode: "inherit" } };
  }
  if (rawModel.mode !== undefined && rawModel.mode !== "custom") {
    return { ok: false, reason: "invalid_model" };
  }
  const provider = rawModel.provider;
  const modelId = rawModel.model;
  const effort = rawModel.reasoningEffort;
  if (typeof provider !== "string" || !MODEL_ID_RE.test(provider)) {
    return { ok: false, reason: "invalid_model_provider" };
  }
  if (typeof modelId !== "string" || !MODEL_ID_RE.test(modelId)) {
    return { ok: false, reason: "invalid_model_id" };
  }
  if (effort !== undefined && (typeof effort !== "string" || !MODEL_ID_RE.test(effort))) {
    return { ok: false, reason: "invalid_reasoning_effort" };
  }
  return {
    ok: true,
    value: {
      mode: "custom",
      provider,
      model: modelId,
      ...(effort ? { reasoningEffort: effort } : {}),
    },
  };
}

/**
 * 校验本项目模型保存入参（POST /model）：
 * - `{ mode: "inherit" }`：恢复跟随宿主默认模型（只读引用），不接受其他字段；
 * - `{ provider, model, reasoningEffort? }` 或 `{ mode: "custom", provider, model, reasoningEffort? }`：
 *   保存插件自有模型选择，仅接受安全标识字符；绝不写宿主默认模型。
 */
export function validateModelSwitchRequest(
  raw: unknown,
): ModelValidationResult<ModelSwitchRequestDto> {
  if (!isObj(raw) || !ownKeysWithin(raw, ["mode", "provider", "model", "reasoningEffort"])) {
    return { ok: false, reason: "invalid_body" };
  }
  if (raw.mode !== undefined && !(MODEL_MODES as readonly unknown[]).includes(raw.mode)) {
    return { ok: false, reason: "invalid_model_mode" };
  }
  if (raw.mode === "inherit") {
    if (
      raw.provider !== undefined ||
      raw.model !== undefined ||
      raw.reasoningEffort !== undefined
    ) {
      return { ok: false, reason: "invalid_body" };
    }
    return { ok: true, value: { mode: "inherit" } };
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
    value: {
      mode: "custom",
      provider,
      model,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    },
  };
}

/** 把模型配置或模型选择归一为同一形状，供 Host 比对读回结果。 */
export function sameModelConfig(
  a: { mode: string; provider?: string; model?: string; reasoningEffort?: string },
  b: { mode: string; provider?: string; model?: string; reasoningEffort?: string },
): boolean {
  const left = normalizeModelConfig(a).value;
  const right = normalizeModelConfig(b).value;
  return (
    left.mode === right.mode &&
    left.provider === right.provider &&
    left.model === right.model &&
    left.reasoningEffort === right.reasoningEffort
  );
}
