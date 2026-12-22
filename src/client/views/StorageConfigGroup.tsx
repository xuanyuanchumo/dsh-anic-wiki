/**
 * 设置页「存储与私有仓库」分组：受控编辑存储模式/快照策略/Git 分支/提交策略与 GitHub 私有远端。
 * 边界：只编辑安全白名单字段；路径/知识包/autoInit 仅只读提示；不展示或保存凭据；不直接发请求。
 * 质量属性：FR-51、FR-52、SEC-02/03、RD-04、MNT-01。
 */
import type { ReactNode } from "react";
import type { StorageSettingsDto } from "../../shared/dto";
import type { StorageDraft } from "../settings-storage-form";
import panel from "./console-panel.module.css";
import settingsPanel from "./settings-panel.module.css";

type Option = readonly [value: string, label: string];

const MODES: readonly Option[] = [
  ["local", "本地目录（默认）"],
  ["git", "本地 Git 仓库"],
];
const SNAPSHOTS: readonly Option[] = [
  ["portable", "可移植快照（默认）"],
  ["pages_only", "仅元数据"],
];
const COMMITS: readonly Option[] = [
  ["onApproval", "审批通过后自动提交"],
  ["manual", "仅手动提交"],
];
const SYNCS: readonly Option[] = [
  ["manual", "仅手动同步（默认）"],
  ["onStartup", "启动时同步"],
  ["afterCommit", "提交后同步"],
];

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className={settingsPanel.field}>
      <span className={settingsPanel.label}>{label}</span>
      {children}
    </label>
  );
}

function SelectField(props: {
  label: string;
  value: string;
  options: readonly Option[];
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <Field label={props.label}>
      <select
        className={panel.select}
        aria-label={props.label}
        value={props.value}
        disabled={props.disabled}
        onChange={(e) => props.onChange(e.target.value)}
      >
        {props.options.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </Field>
  );
}

export interface StorageConfigGroupProps {
  storage: StorageSettingsDto;
  draft: StorageDraft;
  disabled: boolean;
  onDraftChange: (next: StorageDraft) => void;
}

export function StorageConfigGroup({
  storage,
  draft,
  disabled,
  onDraftChange,
}: StorageConfigGroupProps) {
  const set = (partial: Partial<StorageDraft>): void => onDraftChange({ ...draft, ...partial });
  const hint = (text: string): ReactNode => <span className={settingsPanel.fieldHint}>{text}</span>;
  return (
    <div className={`${settingsPanel.group} ${settingsPanel.groupWide}`}>
      <h5 className={settingsPanel.groupTitle}>存储与私有仓库</h5>
      <p className={settingsPanel.fieldHint}>
        存储形态、快照策略、受管分支为结构性配置，保存后需重载生效；切换前建议先执行 awiki_storage
        migrate。远端、重试与提交策略即时生效。
      </p>
      <div className={settingsPanel.storageSubGrid}>
        <SelectField
          label="存储形态"
          value={draft.mode}
          options={MODES}
          disabled={disabled}
          onChange={(v) => set({ mode: v as StorageDraft["mode"] })}
        />
        <SelectField
          label="证据快照策略"
          value={draft.snapshotPolicy}
          options={SNAPSHOTS}
          disabled={disabled}
          onChange={(v) => set({ snapshotPolicy: v as StorageDraft["snapshotPolicy"] })}
        />
        <Field label="Git 受管分支">
          <input
            className={panel.input}
            type="text"
            aria-label="Git 受管分支"
            value={draft.gitBranch}
            placeholder="main"
            disabled={disabled}
            onChange={(e) => set({ gitBranch: e.target.value })}
          />
        </Field>
        <SelectField
          label="提交策略（Git 模式）"
          value={draft.gitCommitStrategy}
          options={COMMITS}
          disabled={disabled}
          onChange={(v) => set({ gitCommitStrategy: v as StorageDraft["gitCommitStrategy"] })}
        />
      </div>

      <div className={settingsPanel.subGroup}>
        <h6 className={settingsPanel.subGroupTitle}>GitHub 私有仓库同步（可选）</h6>
        <label className={settingsPanel.check}>
          <input
            type="checkbox"
            checked={draft.remoteEnabled}
            disabled={disabled}
            onChange={(e) => set({ remoteEnabled: e.target.checked })}
          />
          <span>启用用户自有 GitHub 私有仓库同步（默认关闭）</span>
        </label>
        <Field label="私有仓库地址">
          <input
            className={panel.input}
            type="url"
            inputMode="url"
            aria-label="私有仓库地址"
            value={draft.remoteUrl}
            placeholder="https://github.com/owner/repo.git"
            disabled={disabled}
            onChange={(e) => set({ remoteUrl: e.target.value })}
          />
          {hint(
            "仅支持无凭据 GitHub HTTPS/SSH（git@github.com:owner/repo.git）；请自行建库并配置系统 git 凭据。不保存令牌、不代建仓库、不强制推送。",
          )}
        </Field>
        <div className={settingsPanel.storageSubGrid}>
          <Field label="远端同步时机">
            <select
              className={panel.select}
              aria-label="远端同步时机"
              value={draft.remoteSyncMode}
              disabled={disabled}
              onChange={(e) =>
                set({ remoteSyncMode: e.target.value as StorageDraft["remoteSyncMode"] })
              }
            >
              {SYNCS.map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            {hint("启动时同步仅在重载/启动触发；保存设置不联网。")}
          </Field>
          <Field label="网络重试次数（0–10）">
            <input
              className={panel.input}
              type="number"
              aria-label="网络重试次数（0–10）"
              min={0}
              max={10}
              value={draft.remoteRetryMax}
              disabled={disabled}
              onChange={(e) => set({ remoteRetryMax: Number(e.target.value) })}
            />
          </Field>
          <Field label="重试退避（毫秒）">
            <input
              className={panel.input}
              type="number"
              aria-label="重试退避（毫秒）"
              min={100}
              max={60000}
              value={draft.remoteRetryBackoffMs}
              disabled={disabled}
              onChange={(e) => set({ remoteRetryBackoffMs: Number(e.target.value) })}
            />
          </Field>
        </div>
      </div>

      <div className={settingsPanel.readonlyRow}>
        <span className={settingsPanel.label}>只读信息</span>
        <span className={settingsPanel.valueText}>
          自动初始化 {storage.git.autoInit ? "开启" : "关闭"} · 外部知识包 {storage.packsCount} 个 ·
          路径覆盖 {storage.pathsCustomized ? "已配置" : "默认"}
          （路径与知识包仅由配置文件维护）
        </span>
      </div>
    </div>
  );
}
