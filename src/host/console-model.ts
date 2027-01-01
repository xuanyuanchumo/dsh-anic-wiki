/**
 * 模型目录与插件自有模型设置读取（受控设置服务协作模块）。
 * 职责：只读探测 agentDefaultModel / modelController，把宿主目录归一为 ModelSettingsDto；
 *       合并插件保存的 model.{mode,provider,model,reasoningEffort} 得出当前生效模型与来源。
 * 边界：绝不调用 saveSelection、不读凭据；宿主异常按空目录/空当前模型降级，不抛出。
 * 失败模式：目录/能力缺失返回 canSwitch=false（插件配置不可写）或空 groups；宿主默认缺失时 current=null。
 * 质量属性：FR-31、COMPAT-02、SEC-03、MNT-01。
 */
import type {
  ModelCurrentDto,
  ModelFailureDto,
  ModelGroupDto,
  ModelSettingsDto,
  ModelSourceSetting,
} from "../shared/dto";
import { modelConfigDto, pluginModelSelection } from "../shared/model-config";
import { getService } from "./ctx-get";

const MAX_NAME_CHARS = 200;

/** 清理单行文本并截断（去除控制字符、折叠首尾空白），为空返回 undefined。 */
function field(value: unknown, max = MAX_NAME_CHARS): string | undefined {
  if (typeof value !== "string") return undefined;
  let out = "";
  let count = 0;
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    const isControl =
      (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) || code === 0x7f;
    out += isControl ? " " : ch;
    count += 1;
    if (count >= max * 2) break;
  }
  // 按 Unicode 码点截断，绝不把代理对切成孤立半码元；先裁后剪以保留既有前导空白语义。
  const text = Array.from(out.trim()).slice(0, max).join("");
  return text ? text : undefined;
}

export function sameSelection(a: ModelCurrentDto, b: ModelCurrentDto): boolean {
  return (
    a.provider === b.provider &&
    a.model === b.model &&
    (a.reasoningEffort ?? undefined) === (b.reasoningEffort ?? undefined)
  );
}

export function sanitizeSelection(raw: unknown): ModelCurrentDto | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const provider = field(rec.provider, 128);
  const model = field(rec.model, 128);
  if (!provider || !model) return null;
  const reasoningEffort = field(rec.reasoningEffort, 128);
  return { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) };
}

function parseModelEntry(rawModel: unknown): ModelGroupDto["models"][number] | null {
  if (!rawModel || typeof rawModel !== "object") return null;
  const model = rawModel as Record<string, unknown>;
  const modelId = field(model.id, 128);
  const modelName = field(model.name, MAX_NAME_CHARS);
  if (!modelId || !modelName) return null;
  const reasoning =
    model.reasoning && typeof model.reasoning === "object"
      ? (model.reasoning as Record<string, unknown>)
      : undefined;
  const efforts: Array<{ id: string; name: string }> = [];
  if (reasoning && Array.isArray(reasoning.efforts)) {
    for (const rawEffort of reasoning.efforts) {
      if (!rawEffort || typeof rawEffort !== "object") continue;
      const effort = rawEffort as Record<string, unknown>;
      const effortId = field(effort.id, 64);
      const effortName = field(effort.name, 120);
      if (effortId && effortName) efforts.push({ id: effortId, name: effortName });
    }
  }
  const defaultEffort = field(reasoning?.defaultEffort, 64);
  const description = field(model.description, 500);
  return {
    id: modelId,
    name: modelName,
    ...(description ? { description } : {}),
    reasoningEfforts: efforts,
    ...(defaultEffort ? { defaultReasoningEffort: defaultEffort } : {}),
  };
}

function parseCatalog(rawCatalog: unknown): {
  groups: ModelGroupDto[];
  failures: ModelFailureDto[];
} {
  const groups: ModelGroupDto[] = [];
  const failures: ModelFailureDto[] = [];
  if (!rawCatalog || typeof rawCatalog !== "object") return { groups, failures };
  const rec = rawCatalog as Record<string, unknown>;
  if (Array.isArray(rec.groups)) {
    for (const rawGroup of rec.groups) {
      if (!rawGroup || typeof rawGroup !== "object") continue;
      const group = rawGroup as Record<string, unknown>;
      const id = field(group.id, 128);
      const name = field(group.name, MAX_NAME_CHARS);
      if (!id || !name || !Array.isArray(group.models)) continue;
      const models = group.models
        .map(parseModelEntry)
        .filter((m): m is ModelGroupDto["models"][number] => m !== null);
      if (models.length > 0) groups.push({ id, name, models });
    }
  }
  if (Array.isArray(rec.failures)) {
    for (const rawFailure of rec.failures) {
      if (!rawFailure || typeof rawFailure !== "object") continue;
      const failure = rawFailure as Record<string, unknown>;
      const id = field(failure.id, 128);
      const name = field(failure.name, MAX_NAME_CHARS);
      const message = field(failure.message, 300) ?? "模型目录加载失败";
      if (id && name) failures.push({ id, name, message });
    }
  }
  return { groups: groups.slice(0, 32), failures: failures.slice(0, 16) };
}

export interface ReadModelOptions {
  /** 插件保存的模型配置；缺省/inherit 时只读跟随宿主默认模型。 */
  pluginConfig?: unknown;
  /** 插件配置命名空间是否可写（settings.update 可用）；与宿主 saveSelection 无关。 */
  pluginWritable?: boolean;
  /** 不可写时的原因码（settings_unavailable / namespace_missing / settings_readonly）。 */
  writableReason?: string;
  /** 为 false 时跳过宿主模型目录读取（恢复 follow-host 不依赖目录可用性）；缺省 true。 */
  includeCatalog?: boolean;
}

/** 读取可用模型目录、插件自有配置与宿主默认模型参考；能力缺失/目录为空时诚实降级。 */
export async function readModelSettings(
  ctx: unknown,
  options: ReadModelOptions = {},
): Promise<ModelSettingsDto> {
  const defaultModel = getService(ctx, "agentDefaultModel");
  let rawCurrent: unknown;
  try {
    rawCurrent = defaultModel?.currentSelection?.();
  } catch {
    rawCurrent = undefined;
  }
  const hostCurrent = sanitizeSelection(rawCurrent);
  const configured = modelConfigDto(options.pluginConfig);
  const pluginSelection = pluginModelSelection(configured);
  const current = pluginSelection ?? hostCurrent;
  const source: ModelSourceSetting = pluginSelection ? "plugin" : "host";
  const canSwitch = options.pluginWritable !== false;
  const controller =
    options.includeCatalog === false ? undefined : getService(ctx, "modelController");
  let rawCatalog: unknown;
  if (controller && typeof controller.catalog === "function") {
    try {
      rawCatalog = await controller.catalog();
    } catch {
      rawCatalog = undefined;
    }
  }
  const { groups, failures } = parseCatalog(rawCatalog);
  return {
    canSwitch,
    reason: canSwitch ? "ok" : (options.writableReason ?? "settings_readonly"),
    current,
    source,
    hostCurrent,
    config: configured,
    groups,
    failures,
  };
}
