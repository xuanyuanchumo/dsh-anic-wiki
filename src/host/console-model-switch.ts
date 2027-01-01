/**
 * 本项目独立模型保存用例（受控设置服务协作模块）。
 * 职责：校验入参 → 对照宿主目录校验模型/推理强度 → 写入插件命名空间 model 配置 → 读回校验。
 * 边界：绝不调用宿主 agentDefaultModel.saveSelection；不触碰宿主默认模型配置；不读凭据。
 * 失败模式：可写性缺失 503 model_switch_unavailable；冲突 409 settings_conflict；读回不一致 503。
 * 质量属性：FR-31、COMPAT-02、SEC-03、MNT-01。
 */
import type { ModelCurrentDto, ModelSwitchResultDto } from "../shared/dto";
import { modelConfigDto, normalizeModelConfig } from "../shared/model-config";
import { validateModelSwitchRequest } from "../shared/settings";
import { readModelSettings } from "./console-model";
import { findNamespace, isWritableDescribe, readSettingsService } from "./console-ns";
import { ConsoleError } from "./console-error";
import type { HostLogger } from "./ctx-get";

export interface ModelSwitchDeps {
  ctx: unknown;
  config: {
    model: { mode: "inherit" | "custom"; provider: string; model: string; reasoningEffort: string };
  };
  logger?: HostLogger;
}

/** 保存本项目模型选择：`{mode:"inherit"}` 恢复跟随宿主；否则保存自定义 provider/model/reasoningEffort。 */
export async function switchPluginModel(
  deps: ModelSwitchDeps,
  rawBody: unknown,
): Promise<ModelSwitchResultDto> {
  const parsed = validateModelSwitchRequest(rawBody);
  if (!parsed.ok) {
    throw new ConsoleError(
      400,
      parsed.reason === "invalid_body" || parsed.reason === "invalid_model_mode"
        ? "invalid_body"
        : "model_unknown",
      parsed.reason,
    );
  }
  const settings = readSettingsService(deps.ctx);
  const found = findNamespace(settings);
  if (
    !settings ||
    typeof settings.update !== "function" ||
    found.reason !== "ok" ||
    !found.descriptor ||
    !isWritableDescribe(settings, found.descriptor)
  ) {
    throw new ConsoleError(503, "model_switch_unavailable");
  }
  if (parsed.value.mode === "inherit") {
    // 恢复跟随宿主不读取模型目录：目录为空/变慢/失败时也能随时解除本项目独立配置。
    const inheritSettings = await readModelSettings(deps.ctx, {
      pluginConfig: deps.config.model,
      pluginWritable: true,
      includeCatalog: false,
    });
    // 显式清空已保存的自定义选择，避免宿主配置中残留旧 provider/model 造成误读。
    return await persistModelChoice(
      settings,
      found.descriptor.ns,
      { mode: "inherit", provider: "", model: "", reasoningEffort: "" },
      inheritSettings.hostCurrent ?? null,
      deps.logger,
    );
  }
  const modelSettings = await readModelSettings(deps.ctx, {
    pluginConfig: deps.config.model,
    pluginWritable: true,
  });
  const hostCurrent = modelSettings.hostCurrent ?? null;
  const group = modelSettings.groups.find((item) => item.id === parsed.value.provider);
  const model = group?.models.find((item) => item.id === parsed.value.model);
  if (!group || !model) {
    throw modelSettings.groups.length === 0
      ? new ConsoleError(503, "model_unavailable")
      : new ConsoleError(400, "model_unknown");
  }
  let reasoningEffort = parsed.value.reasoningEffort;
  if (reasoningEffort !== undefined) {
    if (!model.reasoningEfforts.some((effort) => effort.id === reasoningEffort)) {
      throw new ConsoleError(400, "model_unknown", "invalid_reasoning_effort");
    }
  } else if (model.defaultReasoningEffort !== undefined) {
    reasoningEffort = model.defaultReasoningEffort;
  }
  const desired = {
    mode: "custom" as const,
    provider: group.id,
    model: model.id,
    reasoningEffort: reasoningEffort ?? "",
  };
  return await persistModelChoice(settings, found.descriptor.ns, desired, hostCurrent, deps.logger);
}

/** 写入插件 model 配置并以 describe 读回校验；返回归一后的当前生效模型与来源。 */
async function persistModelChoice(
  settings: any,
  ns: string,
  desired: {
    mode: "inherit" | "custom";
    provider?: string;
    model?: string;
    reasoningEffort?: string;
  },
  hostCurrent: ModelCurrentDto | null,
  logger?: HostLogger,
): Promise<ModelSwitchResultDto> {
  const fresh = findNamespace(settings);
  const expectedRevision =
    typeof fresh.descriptor?.revision === "number" ? fresh.descriptor.revision : undefined;
  try {
    await settings.update(ns, { model: desired }, expectedRevision);
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    if (code === "SETTINGS_CONFLICT") throw new ConsoleError(409, "settings_conflict");
    const message = err instanceof Error ? err.message : String(err);
    logger?.warn?.(`anic-wiki: 插件模型配置保存失败：${message.slice(0, 160)}`);
    throw new ConsoleError(503, "model_switch_unavailable");
  }
  const after = findNamespace(settings);
  const normalized = normalizeModelConfig(after.descriptor?.value?.model);
  const expected = normalizeModelConfig(desired).value;
  const same =
    normalized.value.mode === expected.mode &&
    normalized.value.provider === expected.provider &&
    normalized.value.model === expected.model &&
    normalized.value.reasoningEffort === expected.reasoningEffort;
  if (!after.descriptor || !same) {
    throw new ConsoleError(503, "model_switch_unavailable");
  }
  const config = modelConfigDto(normalized.value);
  const current: ModelCurrentDto | null =
    config.mode === "custom"
      ? {
          provider: config.provider!,
          model: config.model!,
          ...(config.reasoningEffort ? { reasoningEffort: config.reasoningEffort } : {}),
        }
      : hostCurrent;
  const nextRevision =
    typeof after.descriptor.revision === "number" ? after.descriptor.revision : undefined;
  return {
    current,
    source: config.mode === "custom" ? "plugin" : "host",
    hostCurrent,
    config,
    ...(nextRevision !== undefined ? { revision: nextRevision } : {}),
  };
}
