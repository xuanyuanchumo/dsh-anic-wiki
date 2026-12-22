/**
 * 设置页共享常量与展示类型（配置表单 / 模型切换 / 反馈入口 / 页面容器共用）。
 * 边界：仅只读常量、错误原因文案与本地消息类型；不发起请求。
 * 质量属性：FR-31、RD-04、MNT-01。
 */
import type { FeedbackRequestDto } from "../../shared/dto";

export const SETTINGS_REASON_TEXT: Readonly<Record<string, string>> = {
  ok: "",
  settings_unavailable: "宿主设置服务不可用（DSH settings 未加载或版本不匹配）。",
  namespace_missing: "未在宿主设置中找到 Anic Wiki 的配置命名空间，无法保存修改。",
  settings_readonly: "当前部署的插件配置为只读，无法从界面保存修改。",
  model_switch_unavailable:
    "宿主默认模型切换不可用（缺少 agentDefaultModel.saveSelection 或模型目录）。",
};

export const SYNC_MODE_TEXT: Readonly<Record<string, string>> = {
  manual: "仅手动",
  onStartup: "启动时",
  afterCommit: "提交后",
};

export const SYNC_STATUS_TEXT: Readonly<Record<string, string>> = {
  disabled: "已停用",
  idle: "已同步",
  pushed: "已推送",
  pulled: "已拉取",
  conflict: "冲突中止",
  degraded: "降级",
  blocked: "已阻止",
};

export const RECALL_ROUTE_OPTIONS = [
  { value: "auto", label: "自动（按问题选择证据/Wiki）" },
  { value: "evidence", label: "仅证据检索" },
  { value: "wiki", label: "仅 Wiki 页面" },
  { value: "both", label: "证据 + Wiki" },
] as const;

const RESTART_FIELD_LABELS: Readonly<Record<string, string>> = {
  "storage.mode": "存储形态",
  "storage.snapshotPolicy": "证据快照策略",
  "storage.dataRoot": "数据根目录",
  "storage.derivedDir": "派生目录",
  "storage.git.localDir": "本地 Git 知识根",
  "storage.git.branch": "Git 受管分支",
  "storage.git.autoInit": "Git 自动初始化",
  "storage.packs": "外部知识包",
};

/** 把需重载生效的字段路径转换为中文短标签；未知字段保留原文。 */
export function restartRequiredText(fields: readonly string[]): string {
  return fields.map((field) => RESTART_FIELD_LABELS[field] ?? field).join("、");
}

export const FEEDBACK_KIND_OPTIONS: ReadonlyArray<{
  value: FeedbackRequestDto["kind"];
  label: string;
}> = [
  { value: "wrong", label: "错误（答案/引用有误）" },
  { value: "missing", label: "缺失（缺少关键资料）" },
  { value: "stale", label: "过时（内容需要更新）" },
  { value: "misjudged", label: "误判（召回或路由不准确）" },
];

export type InlineMessage = { kind: "ok" | "err"; text: string; fix?: string } | null;

/** 按 Unicode 码点计字符长度（与宿主/共享校验一致）。 */
export function charLen(text: string): number {
  return Array.from(text).length;
}
