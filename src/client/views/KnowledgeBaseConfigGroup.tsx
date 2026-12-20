/**
 * 设置页「知识库路由与扩展」分组：默认写入、召回范围与自定义知识库增删改。
 * 职责：以受控草稿编辑知识库配置；变更随「保存配置」一次性提交并受 revision 保护。
 * 边界：不直接发请求；不修改页面/文档内容；移除仍被引用的库时同步回退默认写入并剔除召回范围。
 * 质量属性：FR-29、FR-31、SEC-03、EXT-01、RD-04、MNT-01。
 */
import { useState } from "react";
import type { SettingsConfigDto } from "../../shared/dto";
import {
  MAX_CUSTOM_KNOWLEDGE_BASES,
  type KnowledgeBaseCaptureMode,
} from "../../shared/knowledge-bases";
import { validateCustomKnowledgeBaseEntry } from "../../shared/kb-validation";
import { customKnowledgeBaseErrorText, type SettingsDraft } from "../settings-form";
import chrome from "./chrome.module.css";
import panel from "./console-panel.module.css";
import { Icon } from "./Icon";
import settingsPanel from "./settings-panel.module.css";

export interface KnowledgeBaseConfigGroupProps {
  items: SettingsConfigDto["knowledgeBases"]["items"];
  draft: SettingsDraft;
  disabled: boolean;
  onDraftChange: (partial: Partial<SettingsDraft>) => void;
}

const EMPTY_CAPTURE_HINT: Record<KnowledgeBaseCaptureMode, string> = {
  proposal: "提案式（人工审批后写入）",
  off: "仅手动（不自动捕获）",
};

export function KnowledgeBaseConfigGroup(props: KnowledgeBaseConfigGroupProps) {
  const { items, draft, disabled, onDraftChange } = props;
  const [newId, setNewId] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newCaptureMode, setNewCaptureMode] = useState<KnowledgeBaseCaptureMode>("proposal");
  const [addMsg, setAddMsg] = useState<string | null>(null);

  const builtinOptions = items
    .filter((item) => item.builtin)
    .map((item) => ({ id: item.id, label: item.label }));
  const customOptions = draft.custom.map((item) => ({
    id: item.id,
    label: item.label.trim() || item.id,
  }));
  const knownOptions = [...builtinOptions, ...customOptions];
  const atCapacity = draft.custom.length >= MAX_CUSTOM_KNOWLEDGE_BASES;

  const updateCustom = (id: string, patch: Partial<SettingsDraft["custom"][number]>): void => {
    onDraftChange({
      custom: draft.custom.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    });
  };

  const removeCustom = (id: string): void => {
    const nextCustom = draft.custom.filter((item) => item.id !== id);
    const nextDefault = draft.defaultWrite === id ? "general" : draft.defaultWrite;
    const nextScope = draft.recallScope.filter((scopeId) => scopeId !== id);
    onDraftChange({
      custom: nextCustom,
      defaultWrite: nextDefault,
      recallScope: nextScope,
    });
  };

  const addCustom = (): void => {
    if (disabled || atCapacity) return;
    const parsed = validateCustomKnowledgeBaseEntry({
      id: newId.trim(),
      label: newLabel,
      description: newDescription,
      captureMode: newCaptureMode,
    });
    if (!parsed.ok) {
      setAddMsg(customKnowledgeBaseErrorText(parsed.reason));
      return;
    }
    if (draft.custom.some((item) => item.id === parsed.value.id)) {
      setAddMsg(customKnowledgeBaseErrorText("duplicate_id"));
      return;
    }
    onDraftChange({ custom: [...draft.custom, parsed.value] });
    setNewId("");
    setNewLabel("");
    setNewDescription("");
    setNewCaptureMode("proposal");
    setAddMsg(null);
  };

  return (
    <div className={settingsPanel.group}>
      <h5 className={settingsPanel.groupTitle}>知识库路由与扩展</h5>
      <label className={settingsPanel.field}>
        <span className={settingsPanel.label}>默认写入知识库</span>
        <select
          className={panel.select}
          aria-label="默认写入知识库"
          value={draft.defaultWrite}
          disabled={disabled}
          onChange={(e) => onDraftChange({ defaultWrite: e.target.value })}
        >
          {knownOptions.map((kb) => (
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
            disabled={disabled}
            onChange={(e) =>
              onDraftChange({
                recallScopeAll: e.target.checked,
                recallScope: e.target.checked
                  ? []
                  : draft.recallScope.length
                    ? draft.recallScope
                    : knownOptions.map((kb) => kb.id),
              })
            }
          />
          <span>全部知识库（空范围）</span>
        </label>
        {!draft.recallScopeAll ? (
          <div className={settingsPanel.checkGroup} role="group" aria-label="选择召回知识库">
            {knownOptions.map((kb) => {
              const checked = draft.recallScope.includes(kb.id);
              return (
                <label key={kb.id} className={settingsPanel.check}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={disabled}
                    onChange={(e) => {
                      const nextScope = e.target.checked
                        ? Array.from(new Set([...draft.recallScope, kb.id]))
                        : draft.recallScope.filter((id) => id !== kb.id);
                      onDraftChange({ recallScope: nextScope });
                    }}
                  />
                  <span>
                    {kb.label}（{kb.id}）
                  </span>
                </label>
              );
            })}
            {draft.recallScope.length === 0 ? (
              <span className={settingsPanel.fieldHint}>
                至少保留一个召回知识库，或勾选“全部知识库”。
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      <div className={settingsPanel.readonlyRow}>
        <div className={settingsPanel.customKbHead}>
          <span className={settingsPanel.label}>自定义知识库</span>
          <span className={settingsPanel.customKbCount}>
            {draft.custom.length}/{MAX_CUSTOM_KNOWLEDGE_BASES}
          </span>
        </div>
        <span className={settingsPanel.fieldHint}>
          支持按业务扩展知识库；ID
          创建后不可修改，避免已有页面/文档失联。移除并保存后原有数据仍保留在本地存储，但不再出现在知识库列表与默认检索范围中。
        </span>
      </div>

      {draft.custom.length === 0 ? (
        <div className={settingsPanel.customKbEmpty}>
          尚未配置自定义知识库；可在下方填写 ID、名称与用途后添加。
        </div>
      ) : (
        <div className={settingsPanel.customKbList}>
          {draft.custom.map((item) => (
            <div key={item.id} className={settingsPanel.customKbRow}>
              <div className={settingsPanel.customKbHead}>
                <span className={panel.codeChip}>{item.id}</span>
                <button
                  type="button"
                  className={chrome.button}
                  aria-label={`移除自定义知识库 ${item.id}`}
                  disabled={disabled}
                  onClick={() => removeCustom(item.id)}
                >
                  <Icon name="trash" size={13} />
                  <span>移除</span>
                </button>
              </div>
              <div className={settingsPanel.customKbGrid}>
                <label className={settingsPanel.field}>
                  <span className={settingsPanel.label}>名称</span>
                  <input
                    className={panel.input}
                    type="text"
                    aria-label={`自定义知识库 ${item.id} 名称`}
                    value={item.label}
                    maxLength={40}
                    disabled={disabled}
                    onChange={(e) => updateCustom(item.id, { label: e.target.value })}
                  />
                </label>
                <label className={settingsPanel.field}>
                  <span className={settingsPanel.label}>捕获模式</span>
                  <select
                    className={panel.select}
                    aria-label={`自定义知识库 ${item.id} 捕获模式`}
                    value={item.captureMode}
                    disabled={disabled}
                    onChange={(e) =>
                      updateCustom(item.id, {
                        captureMode: e.target.value as KnowledgeBaseCaptureMode,
                      })
                    }
                  >
                    <option value="proposal">提案式（人工审批后写入）</option>
                    <option value="off">仅手动（不自动捕获）</option>
                  </select>
                </label>
              </div>
              <label className={settingsPanel.field}>
                <span className={settingsPanel.label}>用途说明</span>
                <input
                  className={panel.input}
                  type="text"
                  aria-label={`自定义知识库 ${item.id} 用途说明`}
                  value={item.description}
                  maxLength={200}
                  disabled={disabled}
                  onChange={(e) => updateCustom(item.id, { description: e.target.value })}
                />
              </label>
            </div>
          ))}
        </div>
      )}

      <div className={settingsPanel.customKbAdd}>
        <span className={settingsPanel.label}>新增自定义知识库</span>
        <div className={settingsPanel.customKbAddGrid}>
          <label className={settingsPanel.field}>
            <span className={settingsPanel.label}>ID（小写 kebab-case）</span>
            <input
              className={panel.input}
              type="text"
              aria-label="新知识库 ID"
              value={newId}
              maxLength={32}
              placeholder="例如 team-notes"
              autoComplete="off"
              spellCheck={false}
              disabled={disabled || atCapacity}
              onChange={(e) => {
                setNewId(e.target.value);
                setAddMsg(null);
              }}
            />
          </label>
          <label className={settingsPanel.field}>
            <span className={settingsPanel.label}>名称</span>
            <input
              className={panel.input}
              type="text"
              aria-label="新知识库名称"
              value={newLabel}
              maxLength={40}
              placeholder="例如 团队知识库"
              disabled={disabled || atCapacity}
              onChange={(e) => {
                setNewLabel(e.target.value);
                setAddMsg(null);
              }}
            />
          </label>
        </div>
        <div className={settingsPanel.customKbAddGrid}>
          <label className={settingsPanel.field}>
            <span className={settingsPanel.label}>用途说明（可选）</span>
            <input
              className={panel.input}
              type="text"
              aria-label="新知识库用途说明"
              value={newDescription}
              maxLength={200}
              placeholder="说明该知识库存放什么内容"
              disabled={disabled || atCapacity}
              onChange={(e) => {
                setNewDescription(e.target.value);
                setAddMsg(null);
              }}
            />
          </label>
          <label className={settingsPanel.field}>
            <span className={settingsPanel.label}>捕获模式</span>
            <select
              className={panel.select}
              aria-label="新知识库捕获模式"
              value={newCaptureMode}
              disabled={disabled || atCapacity}
              onChange={(e) => setNewCaptureMode(e.target.value as KnowledgeBaseCaptureMode)}
            >
              <option value="proposal">{EMPTY_CAPTURE_HINT.proposal}</option>
              <option value="off">{EMPTY_CAPTURE_HINT.off}</option>
            </select>
          </label>
        </div>
        <div className={settingsPanel.formActions}>
          <button
            type="button"
            className={chrome.button}
            disabled={disabled || atCapacity || newId.trim() === "" || newLabel.trim() === ""}
            onClick={addCustom}
          >
            <Icon name="plus" size={13} />
            <span>添加自定义知识库</span>
          </button>
          {addMsg ? (
            <span className={settingsPanel.inlineErr} role="alert">
              {addMsg}
            </span>
          ) : atCapacity ? (
            <span className={settingsPanel.inlineMuted}>
              已达到 {MAX_CUSTOM_KNOWLEDGE_BASES} 个自定义知识库上限。
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
