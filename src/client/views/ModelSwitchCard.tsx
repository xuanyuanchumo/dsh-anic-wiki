/**
 * 设置页「本项目模型」卡片：只写 Anic Wiki 插件自有模型配置（dsh-anic-wiki 命名空间），
 * 默认只读跟随 DSH 宿主默认模型；绝不调用宿主 agentDefaultModel.saveSelection。
 * 边界：仅提交 mode=inherit 或 provider/model/reasoningEffort；不改已有会话模型与宿主默认模型；
 *       选择器按宿主模型对象身份派生（无 effect 竞态）；旧 Host 缺 source/config 时按 host 只读跟随展示。
 * 质量属性：FR-31、COMPAT-02、SEC-03、REL-05、MNT-01。
 */
import { useState, type FormEvent } from "react";
import type { ModelSwitchRequestDto, SettingsDto } from "../../shared/dto";
import {
  currentModelOption,
  decodeModelOption,
  encodeModelOption,
  modelChoices,
} from "../settings-form";
import type { MutationOutcome } from "../workbench-utils";
import chrome from "./chrome.module.css";
import panel from "./console-panel.module.css";
import lists from "./console-lists.module.css";
import settingsPanel from "./settings-panel.module.css";
import { Icon } from "./Icon";
import { SETTINGS_REASON_TEXT, type InlineMessage } from "./settings-panel-shared";

export interface ModelSwitchCardProps {
  settings: SettingsDto;
  onSwitchModel: (input: ModelSwitchRequestDto) => Promise<MutationOutcome>;
  onReloadSettings?: () => void;
  reloading?: boolean;
}

/** 仅在目标模型声明了该档位时返回它；空串表示不显式指定（沿用提供方默认）。 */
function validEffort(choices: ReturnType<typeof modelChoices>, effort: string | undefined): string {
  return effort && choices.efforts.some((item) => item.id === effort) ? effort : "";
}

function initialEffort(settings: SettingsDto, choice: string): string {
  const choices = modelChoices(settings, choice);
  if (choices.efforts.length === 0) return "";
  const decoded = decodeModelOption(choice);
  const current = settings.model.current;
  const sameCurrent =
    decoded !== null &&
    current !== null &&
    decoded.provider === current.provider &&
    decoded.model === current.model;
  // 仅同一模型沿用当前有效档位；切换到其他模型时不得携带目标模型不支持的 effort。
  const currentEffort = sameCurrent ? validEffort(choices, current?.reasoningEffort) : "";
  if (currentEffort) return currentEffort;
  return validEffort(choices, choices.defaultEffort);
}

export function ModelSwitchCard({
  settings,
  onSwitchModel,
  onReloadSettings,
  reloading = false,
}: ModelSwitchCardProps) {
  const model = settings.model;
  const current = model.current;
  // 旧 Host 不返回 source/config：按「只读跟随宿主默认模型」展示，且禁止保存（旧接口会改宿主默认）。
  const legacyHost = model.source === undefined || model.config === undefined;
  const source = model.source ?? "host";
  const writableModel = model.canSwitch && !legacyHost;
  const hostCurrent =
    model.hostCurrent === undefined ? (source === "host" ? current : null) : model.hostCurrent;
  const baseChoice = currentModelOption(settings);
  const [editState, setEditState] = useState<{
    base: SettingsDto["model"];
    choice: string;
    effort: string;
  } | null>(null);
  const active = editState && editState.base === model ? editState : null;
  const modelChoice = active ? active.choice : baseChoice;
  const modelEffort = active ? active.effort : initialEffort(settings, baseChoice);
  const [switchingModel, setSwitchingModel] = useState(false);
  const [modelMsg, setModelMsg] = useState<InlineMessage>(null);

  const choices = modelChoices(settings, modelChoice);
  const decodedSelection = decodeModelOption(modelChoice);
  const currentOption = current ? encodeModelOption(current.provider, current.model) : "";
  const selectionInGroups =
    decodedSelection !== null &&
    model.groups.some(
      (group) =>
        group.id === decodedSelection.provider &&
        group.models.some((item) => item.id === decodedSelection.model),
    );
  const selectedModel =
    decodedSelection === null
      ? undefined
      : model.groups
          .find((group) => group.id === decodedSelection.provider)
          ?.models.find((item) => item.id === decodedSelection.model);
  const defaultEffort = validEffort(choices, choices.defaultEffort);
  const hasDefaultEffort = defaultEffort !== "";
  const normalizedCurrentEffort = validEffort(choices, current?.reasoningEffort) || defaultEffort;
  const isSameModel =
    decodedSelection !== null &&
    current !== null &&
    decodedSelection.provider === current.provider &&
    decodedSelection.model === current.model &&
    normalizedCurrentEffort === modelEffort;
  // 跟随宿主时允许把同一模型「固定」为本项目独立配置；独立配置下未改动则禁用保存。
  // 当前选择不在宿主目录中时也禁止提交（服务端必拒绝），但独立配置仍可恢复跟随宿主。
  const submitDisabled =
    !writableModel ||
    switchingModel ||
    !decodedSelection ||
    !selectionInGroups ||
    (source === "plugin" && isSameModel);

  const saveModel = async (input: ModelSwitchRequestDto, okText: string): Promise<void> => {
    if (switchingModel) return;
    setSwitchingModel(true);
    setModelMsg(null);
    const outcome = await onSwitchModel(input);
    if (outcome.ok) {
      setModelMsg({ kind: "ok", text: okText });
    } else {
      setModelMsg({ kind: "err", text: outcome.err.text, fix: outcome.err.fix });
    }
    setSwitchingModel(false);
  };

  const handleSwitchModel = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!decodedSelection || switchingModel) return;
    const input: ModelSwitchRequestDto = {
      mode: "custom",
      provider: decodedSelection.provider,
      model: decodedSelection.model,
      ...(choices.efforts.length > 0 && modelEffort ? { reasoningEffort: modelEffort } : {}),
    };
    await saveModel(
      input,
      `已保存本项目独立模型 ${decodedSelection.provider} / ${decodedSelection.model}。仅 Anic Wiki 的编译增强、审稿与学习辅助使用该选择，不会改变宿主默认模型或新会话。`,
    );
  };

  const handleInherit = async (): Promise<void> => {
    if (switchingModel) return;
    await saveModel({ mode: "inherit" }, "已恢复跟随宿主默认模型（只读引用，不改动宿主配置）。");
  };
  const inheritButton =
    source === "plugin" ? (
      <button
        type="button"
        className={chrome.button}
        onClick={() => void handleInherit()}
        disabled={!writableModel || switchingModel}
        title="恢复只读跟随 DSH 宿主默认模型（不改动宿主配置）"
      >
        恢复跟随宿主默认模型
      </button>
    ) : null;
  const modelFeedback = modelMsg ? (
    <span
      className={modelMsg.kind === "ok" ? settingsPanel.inlineOk : settingsPanel.inlineErr}
      role={modelMsg.kind === "err" ? "alert" : "status"}
    >
      {modelMsg.text}
      {modelMsg.fix ? `（${modelMsg.fix}）` : ""}
    </span>
  ) : null;

  return (
    <section className={settingsPanel.card} aria-label="本项目模型">
      <div className={settingsPanel.cardHead}>
        <div>
          <h4 className={settingsPanel.cardTitle}>本项目模型</h4>
          <p className={settingsPanel.cardHint}>
            仅影响 Anic Wiki 自身的编译增强、审稿与学习辅助。默认只读跟随 DSH
            宿主默认模型；选择并保存后使用本项目独立配置，不会修改宿主默认模型、DSH
            设置或新会话使用的模型。
          </p>
        </div>
        <div className={settingsPanel.headActions}>
          {onReloadSettings ? (
            <button
              type="button"
              className={chrome.button}
              onClick={onReloadSettings}
              disabled={reloading || switchingModel}
              title="重新读取宿主模型目录与本项目模型配置（新增凭据或模型配置后使用）"
            >
              <Icon name="refresh" size={13} />
              <span>{reloading ? "刷新中…" : "刷新模型目录"}</span>
            </button>
          ) : null}
          <span className={panel.codeChip}>
            {writableModel ? (source === "plugin" ? "本项目独立配置" : "跟随宿主") : "只读"}
          </span>
        </div>
      </div>
      {!writableModel ? (
        <div className={panel.noticeWarn} role="status">
          {legacyHost
            ? "当前宿主模型设置接口为旧版，仅只读跟随宿主默认模型，无法保存本项目独立模型。"
            : model.reason === "settings_readonly" || model.reason === "ok"
              ? "插件配置当前不可写，无法保存本项目模型选择。"
              : (SETTINGS_REASON_TEXT[model.reason] ??
                "插件配置当前不可写，无法保存本项目模型选择。")}
        </div>
      ) : null}
      <div className={settingsPanel.currentModelRow}>
        <span className={settingsPanel.label}>当前生效模型</span>
        {current ? (
          <span className={settingsPanel.currentModel}>
            <span className={panel.codeChip}>{current.provider}</span>
            <strong>{current.model}</strong>
            {current.reasoningEffort ? (
              <span className={panel.badge}>推理强度 {current.reasoningEffort}</span>
            ) : null}
            <span className={panel.badge}>
              {source === "plugin" ? "独立配置" : "继承宿主默认（只读）"}
            </span>
          </span>
        ) : (
          <span className={settingsPanel.inlineMuted}>未配置可用模型</span>
        )}
      </div>
      {source === "plugin" ? (
        <div className={settingsPanel.currentModelRow}>
          <span className={settingsPanel.label}>宿主默认模型（仅参考）</span>
          {hostCurrent ? (
            <span className={settingsPanel.currentModel}>
              <span className={panel.codeChip}>{hostCurrent.provider}</span>
              <strong>{hostCurrent.model}</strong>
              {hostCurrent.reasoningEffort ? (
                <span className={panel.badge}>推理强度 {hostCurrent.reasoningEffort}</span>
              ) : null}
            </span>
          ) : (
            <span className={settingsPanel.inlineMuted}>未配置默认模型</span>
          )}
          <span className={settingsPanel.fieldHint}>
            本项目使用独立配置，不受宿主默认模型影响。
          </span>
        </div>
      ) : null}
      {model.failures.length > 0 ? (
        <div className={panel.noticeWarn} role="status">
          部分模型提供方目录加载失败：
          {model.failures.map((f) => `${f.name}（${f.message}）`).join("、")}
        </div>
      ) : null}
      {model.groups.length === 0 ? (
        <div className={settingsPanel.formActions}>
          <span className={lists.emptySmall}>
            宿主未返回可用模型目录，无法保存新的本项目模型选择。
            {source === "plugin" ? "可恢复为跟随宿主默认模型。" : ""}
          </span>
          {inheritButton}
          {modelFeedback}
        </div>
      ) : (
        <form className={settingsPanel.modelForm} onSubmit={(e) => void handleSwitchModel(e)}>
          <label className={settingsPanel.field}>
            <span className={settingsPanel.label}>模型</span>
            <select
              className={panel.select}
              aria-label="模型"
              value={modelChoice}
              disabled={!model.canSwitch || switchingModel}
              onChange={(e) => {
                const next = e.target.value;
                setEditState({
                  base: model,
                  choice: next,
                  effort: initialEffort(settings, next),
                });
                setModelMsg(null);
              }}
            >
              {current && !selectionInGroups ? (
                <option value={currentOption}>
                  当前：{current.provider} / {current.model}（不在目录中）
                </option>
              ) : !decodedSelection ? (
                <option value="">请选择模型</option>
              ) : null}
              {model.groups.map((group) => (
                <optgroup key={group.id} label={group.name}>
                  {group.models.map((item) => (
                    <option
                      key={`${group.id}\n${item.id}`}
                      value={encodeModelOption(group.id, item.id)}
                    >
                      {item.name}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            {selectedModel?.description ? (
              <span className={settingsPanel.fieldHint}>{selectedModel.description}</span>
            ) : null}
          </label>
          {choices.efforts.length > 0 ? (
            <label className={settingsPanel.field}>
              <span className={settingsPanel.label}>推理强度</span>
              <select
                className={panel.select}
                aria-label="推理强度"
                value={modelEffort}
                disabled={!model.canSwitch || switchingModel}
                onChange={(e) => {
                  setEditState({ base: model, choice: modelChoice, effort: e.target.value });
                  setModelMsg(null);
                }}
              >
                {!hasDefaultEffort ? <option value="">提供方默认</option> : null}
                {choices.efforts.map((effort) => (
                  <option key={effort.id} value={effort.id}>
                    {effort.name}
                  </option>
                ))}
              </select>
              {!hasDefaultEffort ? (
                <span className={settingsPanel.fieldHint}>
                  不指定推理强度，由提供方按模型默认策略处理。
                </span>
              ) : null}
            </label>
          ) : null}
          <div className={settingsPanel.formActions}>
            <button type="submit" className={chrome.buttonPrimary} disabled={submitDisabled}>
              {switchingModel ? "保存中…" : "保存本项目模型"}
            </button>
            {inheritButton}
            {modelFeedback ?? (
              <span className={settingsPanel.inlineMuted}>
                {source === "plugin"
                  ? "已有会话的模型不受影响，请在输入框模型菜单或 /model 中单独切换。"
                  : "保存后将固定为本项目独立模型，不再随宿主默认模型变化。"}
              </span>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
