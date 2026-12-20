/**
 * 设置页「相关配置」受控表单：本地校验先于请求、最小 diff 保存、失败与冲突提示。
 * 边界：字段来自 shared/settings 的 SettingsConfigDto；仅经 buildSettingsPatch 生成白名单 patch；
 * 不直接拼装网络请求；草稿按配置对象身份派生（无 effect 同步竞态）。
 * 质量属性：FR-31、SEC-03、REL-05、RD-04、MNT-01。
 */
import { useMemo, useState, type FormEvent } from "react";
import type { SettingsConfigDto, SettingsDto, SettingsPatchDto } from "../../shared/dto";
import { buildSettingsPatch, draftFromSettingsConfig, type SettingsDraft } from "../settings-form";
import type { MutationOutcome } from "../workbench-utils";
import chrome from "./chrome.module.css";
import panel from "./console-panel.module.css";
import settingsPanel from "./settings-panel.module.css";
import { RECALL_ROUTE_OPTIONS, type InlineMessage } from "./settings-panel-shared";

export interface SettingsConfigFormProps {
  settings: SettingsDto;
  onSaveConfig: (patch: SettingsPatchDto) => Promise<MutationOutcome>;
}

export function SettingsConfigForm({ settings, onSaveConfig }: SettingsConfigFormProps) {
  const cfg = settings.config;
  const editable = settings.editable;
  const kbItems = cfg.knowledgeBases.items;
  const baseDraft = useMemo(() => draftFromSettingsConfig(cfg), [cfg]);
  const [editState, setEditState] = useState<{
    base: SettingsConfigDto;
    draft: SettingsDraft;
  } | null>(null);
  const draft = editState && editState.base === cfg ? editState.draft : baseDraft;
  const [savingConfig, setSavingConfig] = useState(false);
  const [configMsg, setConfigMsg] = useState<InlineMessage>(null);
  const dirty = JSON.stringify(baseDraft) !== JSON.stringify(draft);

  const updateDraft = (partial: Partial<SettingsDraft>): void => {
    setEditState({ base: cfg, draft: { ...draft, ...partial } });
    setConfigMsg(null);
  };

  const handleSaveConfig = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (savingConfig) return;
    const res = buildSettingsPatch(draft, cfg);
    if (!res.ok) {
      setConfigMsg({ kind: "err", text: res.reason, fix: "修正对应字段后重新保存" });
      return;
    }
    setSavingConfig(true);
    setConfigMsg(null);
    const outcome = await onSaveConfig(res.patch);
    if (outcome.ok) {
      setConfigMsg({ kind: "ok", text: "配置已保存并即时生效。" });
    } else {
      setConfigMsg({ kind: "err", text: outcome.err.text, fix: outcome.err.fix });
    }
    setSavingConfig(false);
  };

  return (
    <form className={settingsPanel.card} noValidate onSubmit={(e) => void handleSaveConfig(e)}>
      <div className={settingsPanel.cardHead}>
        <div>
          <h4 className={settingsPanel.cardTitle}>相关配置</h4>
          <p className={settingsPanel.cardHint}>
            仅显示可安全调整的字段；敏感/结构性字段（路径、密钥、审批强制项）不在界面暴露。
          </p>
        </div>
        <span className={panel.codeChip}>
          {editable && typeof settings.revision === "number"
            ? `revision ${settings.revision}`
            : "只读"}
        </span>
      </div>

      <fieldset className={settingsPanel.fieldset} disabled={!editable || savingConfig}>
        <div className={settingsPanel.formGrid}>
          <div className={settingsPanel.group}>
            <h5 className={settingsPanel.groupTitle}>知识库路由</h5>
            <label className={settingsPanel.field}>
              <span className={settingsPanel.label}>默认写入知识库</span>
              <select
                className={panel.select}
                value={draft.defaultWrite}
                onChange={(e) => updateDraft({ defaultWrite: e.target.value })}
              >
                {kbItems.map((kb) => (
                  <option key={kb.id} value={kb.id}>
                    {kb.label}（{kb.id}）
                  </option>
                ))}
              </select>
              <span className={settingsPanel.fieldHint}>
                新导入/新编译且未显式指定知识库时写入该库，也决定自动捕获目标。
              </span>
            </label>
            <div className={settingsPanel.field}>
              <span className={settingsPanel.label}>逐轮召回范围</span>
              <label className={settingsPanel.check}>
                <input
                  type="checkbox"
                  checked={draft.recallScopeAll}
                  onChange={(e) =>
                    updateDraft({
                      recallScopeAll: e.target.checked,
                      recallScope: e.target.checked
                        ? []
                        : draft.recallScope.length
                          ? draft.recallScope
                          : kbItems.map((kb) => kb.id),
                    })
                  }
                />
                <span>全部知识库（空范围）</span>
              </label>
              {!draft.recallScopeAll ? (
                <div className={settingsPanel.checkGroup} role="group" aria-label="选择召回知识库">
                  {kbItems.map((kb) => {
                    const checked = draft.recallScope.includes(kb.id);
                    return (
                      <label key={kb.id} className={settingsPanel.check}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const currentScope = draft.recallScope;
                            const nextScope = e.target.checked
                              ? Array.from(new Set([...currentScope, kb.id]))
                              : currentScope.filter((id) => id !== kb.id);
                            updateDraft({ recallScope: nextScope });
                          }}
                        />
                        <span>{kb.label}</span>
                      </label>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>

          <div className={settingsPanel.group}>
            <h5 className={settingsPanel.groupTitle}>编译与捕获</h5>
            <label className={settingsPanel.field}>
              <span className={settingsPanel.label}>自动捕获模式</span>
              <select
                className={panel.select}
                value={draft.autoCaptureMode}
                onChange={(e) =>
                  updateDraft({
                    autoCaptureMode: e.target.value as SettingsDraft["autoCaptureMode"],
                  })
                }
              >
                <option value="proposal">提案式（人工审批后写入）</option>
                <option value="off">关闭自动捕获（仅手动）</option>
              </select>
            </label>
            <label className={settingsPanel.check}>
              <input
                type="checkbox"
                checked={draft.llmEnabled}
                onChange={(e) => updateDraft({ llmEnabled: e.target.checked })}
              />
              <span>启用宿主 LLM 增强编译（失败自动回退确定性编译）</span>
            </label>
            <div className={settingsPanel.readonlyRow}>
              <span className={settingsPanel.label}>审批强制项</span>
              <span className={panel.badgeStrong}>Vault 写入必须审批 · 始终开启</span>
            </div>
          </div>

          <div className={settingsPanel.group}>
            <h5 className={settingsPanel.groupTitle}>召回预算与路由</h5>
            <label className={settingsPanel.check}>
              <input
                type="checkbox"
                checked={draft.recallEnabled}
                onChange={(e) => updateDraft({ recallEnabled: e.target.checked })}
              />
              <span>启用逐轮自动召回</span>
            </label>
            <label className={settingsPanel.field}>
              <span className={settingsPanel.label}>召回路由</span>
              <select
                className={panel.select}
                value={draft.recallRoute}
                onChange={(e) =>
                  updateDraft({ recallRoute: e.target.value as SettingsDraft["recallRoute"] })
                }
              >
                {RECALL_ROUTE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
            <div className={settingsPanel.numberRow}>
              <label className={settingsPanel.field}>
                <span className={settingsPanel.label}>证据候选 topK</span>
                <input
                  className={panel.input}
                  type="number"
                  min={1}
                  max={10}
                  step={1}
                  value={draft.topK}
                  onChange={(e) => updateDraft({ topK: Number(e.target.value) })}
                />
              </label>
              <label className={settingsPanel.field}>
                <span className={settingsPanel.label}>Wiki 候选 wikiTopK</span>
                <input
                  className={panel.input}
                  type="number"
                  min={1}
                  max={10}
                  step={1}
                  value={draft.wikiTopK}
                  onChange={(e) => updateDraft({ wikiTopK: Number(e.target.value) })}
                />
              </label>
            </div>
            <div className={settingsPanel.readonlyRow}>
              <span className={settingsPanel.label}>预算与截止</span>
              <span className={settingsPanel.valueText}>
                总预算 {cfg.recall.maxTokens} tk · 证据 {cfg.recall.evidenceMaxTokens} · Wiki{" "}
                {cfg.recall.wikiMaxTokens} · 截止 {cfg.recall.deadlineMs} ms
              </span>
            </div>
          </div>

          <div className={settingsPanel.group}>
            <h5 className={settingsPanel.groupTitle}>提案、观测与界面</h5>
            <div className={settingsPanel.numberRow}>
              <label className={settingsPanel.field}>
                <span className={settingsPanel.label}>提案留存（天）</span>
                <input
                  className={panel.input}
                  type="number"
                  min={1}
                  max={365}
                  step={1}
                  value={draft.proposalRetentionDays}
                  onChange={(e) => updateDraft({ proposalRetentionDays: Number(e.target.value) })}
                />
              </label>
              <label className={settingsPanel.field}>
                <span className={settingsPanel.label}>提案上限</span>
                <input
                  className={panel.input}
                  type="number"
                  min={1}
                  max={500}
                  step={1}
                  value={draft.proposalMaxCount}
                  onChange={(e) => updateDraft({ proposalMaxCount: Number(e.target.value) })}
                />
              </label>
            </div>
            <label className={settingsPanel.check}>
              <input
                type="checkbox"
                checked={draft.observabilityEnabled}
                onChange={(e) => updateDraft({ observabilityEnabled: e.target.checked })}
              />
              <span>启用本地观测事件与统计</span>
            </label>
            <div className={settingsPanel.numberRow}>
              <label className={settingsPanel.field}>
                <span className={settingsPanel.label}>观测留存（天）</span>
                <input
                  className={panel.input}
                  type="number"
                  min={1}
                  max={365}
                  step={1}
                  value={draft.observabilityRetentionDays}
                  onChange={(e) =>
                    updateDraft({ observabilityRetentionDays: Number(e.target.value) })
                  }
                />
              </label>
              <label className={settingsPanel.field}>
                <span className={settingsPanel.label}>UI 检索上限（1–10）</span>
                <input
                  className={panel.input}
                  type="number"
                  min={1}
                  max={10}
                  step={1}
                  value={draft.maxSearchResults}
                  onChange={(e) => updateDraft({ maxSearchResults: Number(e.target.value) })}
                />
              </label>
            </div>
            <div className={settingsPanel.numberRow}>
              <label className={settingsPanel.field}>
                <span className={settingsPanel.label}>UI 刷新间隔（ms）</span>
                <input
                  className={panel.input}
                  type="number"
                  min={0}
                  max={60000}
                  step={1}
                  value={draft.refreshIntervalMs}
                  onChange={(e) => updateDraft({ refreshIntervalMs: Number(e.target.value) })}
                />
                <span className={settingsPanel.fieldHint}>0 禁用轮询，或 500–60000 的整数。</span>
              </label>
              <div className={settingsPanel.field}>
                <span className={settingsPanel.label}>会话插件记录</span>
                <label className={settingsPanel.check}>
                  <input
                    type="checkbox"
                    checked={draft.sessionRecords}
                    onChange={(e) => updateDraft({ sessionRecords: e.target.checked })}
                  />
                  <span>写入会话插件记录</span>
                </label>
              </div>
            </div>
            <div className={settingsPanel.readonlyRow}>
              <span className={settingsPanel.label}>只读信息</span>
              <span className={settingsPanel.valueText}>
                UI {cfg.ui.enabled ? "已启用" : "未启用"} · 前缀 {cfg.ui.routePrefix} · 向量{" "}
                {cfg.evidence.vectorEnabled ? "开启" : "关闭"} · 单文档上限{" "}
                {cfg.evidence.maxSourceBytes} B · 旧工具别名{" "}
                {cfg.compat.legacyToolNames ? "开启" : "关闭"}
              </span>
            </div>
          </div>
        </div>

        <div className={settingsPanel.formActions}>
          <button
            type="submit"
            className={chrome.buttonPrimary}
            disabled={!editable || savingConfig || !dirty}
          >
            {savingConfig ? "保存中…" : "保存配置"}
          </button>
          <button
            type="button"
            className={chrome.button}
            disabled={!dirty || savingConfig}
            onClick={() => {
              setEditState(null);
              setConfigMsg(null);
            }}
          >
            还原修改
          </button>
          {configMsg ? (
            <span
              className={configMsg.kind === "ok" ? settingsPanel.inlineOk : settingsPanel.inlineErr}
              role={configMsg.kind === "err" ? "alert" : "status"}
            >
              {configMsg.text}
              {configMsg.fix ? `（${configMsg.fix}）` : ""}
            </span>
          ) : !editable ? (
            <span className={settingsPanel.inlineMuted}>只读模式下不可保存</span>
          ) : null}
        </div>
      </fieldset>
    </form>
  );
}
