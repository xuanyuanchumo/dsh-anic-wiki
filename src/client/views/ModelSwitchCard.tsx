/**
 * 设置页「模型切换」卡片：委派宿主默认模型保存并读回确认，目录为空/不可切换时诚实降级。
 * 边界：仅提交 provider/model/reasoningEffort；不改已有会话模型；选择器按宿主模型对象身份派生（无 effect 竞态）。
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

  const handleSwitchModel = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!decodedSelection || switchingModel) return;
    const input: ModelSwitchRequestDto = {
      provider: decodedSelection.provider,
      model: decodedSelection.model,
      ...(choices.efforts.length > 0 && modelEffort ? { reasoningEffort: modelEffort } : {}),
    };
    setSwitchingModel(true);
    setModelMsg(null);
    const outcome = await onSwitchModel(input);
    if (outcome.ok) {
      setModelMsg({
        kind: "ok",
        text: `已切换宿主默认模型为 ${decodedSelection.provider} / ${decodedSelection.model}。后续新建会话与编译增强将使用该选择。`,
      });
    } else {
      setModelMsg({ kind: "err", text: outcome.err.text, fix: outcome.err.fix });
    }
    setSwitchingModel(false);
  };

  return (
    <section className={settingsPanel.card} aria-label="模型切换">
      <div className={settingsPanel.cardHead}>
        <div>
          <h4 className={settingsPanel.cardTitle}>模型切换</h4>
          <p className={settingsPanel.cardHint}>
            切换对象是 DSH 宿主默认模型：Anic Wiki
            的编译增强复用它，同时影响之后新建的会话；已有会话可在输入框或 /model 中单独切换。
          </p>
        </div>
        <div className={settingsPanel.headActions}>
          {onReloadSettings ? (
            <button
              type="button"
              className={chrome.button}
              onClick={onReloadSettings}
              disabled={reloading || switchingModel}
              title="重新读取宿主模型目录与默认模型（新增凭据或模型配置后使用）"
            >
              <Icon name="refresh" size={13} />
              <span>{reloading ? "刷新中…" : "刷新模型目录"}</span>
            </button>
          ) : null}
          <span className={panel.codeChip}>{model.canSwitch ? "可切换" : "只读"}</span>
        </div>
      </div>
      {!model.canSwitch ? (
        <div className={panel.noticeWarn} role="status">
          {SETTINGS_REASON_TEXT[model.reason] ?? "宿主未暴露默认模型保存能力。"}
        </div>
      ) : null}
      <div className={settingsPanel.currentModelRow}>
        <span className={settingsPanel.label}>当前默认模型</span>
        {current ? (
          <span className={settingsPanel.currentModel}>
            <span className={panel.codeChip}>{current.provider}</span>
            <strong>{current.model}</strong>
            {current.reasoningEffort ? (
              <span className={panel.badge}>推理强度 {current.reasoningEffort}</span>
            ) : null}
          </span>
        ) : (
          <span className={settingsPanel.inlineMuted}>未配置默认模型</span>
        )}
      </div>
      {model.failures.length > 0 ? (
        <div className={panel.noticeWarn} role="status">
          部分模型提供方目录加载失败：
          {model.failures.map((f) => `${f.name}（${f.message}）`).join("、")}
        </div>
      ) : null}
      {model.groups.length === 0 ? (
        <div className={lists.emptySmall}>宿主未返回可用模型目录，无法从工作台切换默认模型。</div>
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
            <button
              type="submit"
              className={chrome.buttonPrimary}
              disabled={!model.canSwitch || switchingModel || !decodedSelection || isSameModel}
            >
              {switchingModel ? "切换中…" : "切换默认模型"}
            </button>
            {modelMsg ? (
              <span
                className={
                  modelMsg.kind === "ok" ? settingsPanel.inlineOk : settingsPanel.inlineErr
                }
                role={modelMsg.kind === "err" ? "alert" : "status"}
              >
                {modelMsg.text}
                {modelMsg.fix ? `（${modelMsg.fix}）` : ""}
              </span>
            ) : (
              <span className={settingsPanel.inlineMuted}>
                已有会话请使用输入框模型菜单或 /model 命令切换。
              </span>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
