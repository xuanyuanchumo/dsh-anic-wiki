/**
 * 插件自有模型配置（L0）：模式、选择与归一化。
 * 职责：把 Anic Wiki 的 model.{mode,provider,model,reasoningEffort} 归一为稳定结构，并派生当前独立选择。
 * 边界：纯函数，无 Node/DOM 依赖；不访问宿主服务、不读凭据；绝不触碰宿主默认模型。
 * 失败模式：非法值回默认 inherit 并记入 degraded，不抛异常。
 * 质量属性：FR-31、COMPAT-02、SEC-03、MNT-01。
 */
import type { ModelConfigDto, ModelCurrentDto, ModelModeSetting } from "./settings-dto";

/** 模型标识安全字符集：与宿主目录中的 provider/model/reasoningEffort 标识一致。 */
export const MODEL_ID_RE = /^[A-Za-z0-9._:/@+-]{1,128}$/;
export const MODEL_MODES: readonly ModelModeSetting[] = ["inherit", "custom"];

/**
 * 规范化后的插件模型配置（空字符串表示未指定）。
 * 注意：DSH Schemastery 未显式给 `.default()` 的 string 字段在默认 Config 中为 undefined，
 * 因此允许空值/undefined，对外统一用 "" 表示未指定。
 */
export interface PluginModelConfig {
  mode: ModelModeSetting;
  provider: string;
  model: string;
  reasoningEffort: string;
}

export const DEFAULT_MODEL_CONFIG: Readonly<PluginModelConfig> = Object.freeze({
  mode: "inherit",
  provider: "",
  model: "",
  reasoningEffort: "",
});

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** 解包 DSH Schemastery volatile 引用（.get()）；普通值原样返回（与 config-normalize 同语义）。 */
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

function text(value: unknown): { value: string; invalid: boolean } {
  value = unwrap(value);
  if (value === undefined) return { value: "", invalid: false };
  if (typeof value !== "string") return { value: "", invalid: true };
  return { value: value.trim(), invalid: false };
}

/**
 * 归一插件模型配置：mode 仅 inherit|custom；custom 必须给出合法 provider/model 且 effort 可选合法。
 * 非法 custom（缺 provider/model 或标识非法）整体回退 inherit 并记 degraded；inherit 下清空已保存选择。
 */
export function normalizeModelConfig(raw: unknown): {
  value: PluginModelConfig;
  degraded: string[];
} {
  const degraded: string[] = [];
  const unwrapped = unwrap(raw);
  const rec = isObj(unwrapped) ? unwrapped : {};
  let mode: ModelModeSetting = "inherit";
  const rawMode = unwrap(rec.mode);
  if (rawMode !== undefined) {
    if (rawMode === "inherit" || rawMode === "custom") mode = rawMode;
    else degraded.push("config:model.mode");
  }
  const provider = text(rec.provider);
  const model = text(rec.model);
  const effort = text(rec.reasoningEffort);
  if (provider.invalid) degraded.push("config:model.provider");
  if (model.invalid) degraded.push("config:model.model");
  if (effort.invalid) degraded.push("config:model.reasoningEffort");
  let outProvider = provider.value;
  let outModel = model.value;
  let outEffort = effort.value;
  if (mode === "custom") {
    if (!MODEL_ID_RE.test(outProvider)) {
      degraded.push("config:model.provider");
      outProvider = "";
    }
    if (!MODEL_ID_RE.test(outModel)) {
      degraded.push("config:model.model");
      outModel = "";
    }
    if (outEffort !== "" && !MODEL_ID_RE.test(outEffort)) {
      degraded.push("config:model.reasoningEffort");
      outEffort = "";
    }
    if (!outProvider || !outModel) {
      mode = "inherit";
      degraded.push("config:model.mode");
    }
  }
  if (mode === "inherit") {
    outProvider = "";
    outModel = "";
    outEffort = "";
  }
  return {
    value: { mode, provider: outProvider, model: outModel, reasoningEffort: outEffort },
    degraded: Array.from(new Set(degraded)),
  };
}

/** 派生插件独立模型选择；inherit 或配置不完整时返回 null（由调用方回退宿主默认模型）。 */
export function pluginModelSelection(raw: unknown): ModelCurrentDto | null {
  const { value } = normalizeModelConfig(raw);
  if (value.mode !== "custom") return null;
  return {
    provider: value.provider,
    model: value.model,
    ...(value.reasoningEffort ? { reasoningEffort: value.reasoningEffort } : {}),
  };
}

/** 生成对外投影的模型配置 DTO（不含空字段与凭据）。 */
export function modelConfigDto(raw: unknown): ModelConfigDto {
  const { value } = normalizeModelConfig(raw);
  if (value.mode !== "custom") return { mode: "inherit" };
  return {
    mode: "custom",
    provider: value.provider,
    model: value.model,
    ...(value.reasoningEffort ? { reasoningEffort: value.reasoningEffort } : {}),
  };
}
