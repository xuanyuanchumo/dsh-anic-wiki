/**
 * 知识库视图展示元数据：知识库卡片图标、页面类型中文标签与健康巡检标签。
 * 页面类型标签统一 re-export 自共享层，避免客户端与工具/健康巡检漂移。
 */
import type { IconName } from "./Icon";

export const KB_ICONS: Record<string, IconName> = {
  general: "general",
  experience: "experience",
  project: "project",
  custom: "custom",
};

export { PAGE_TYPE_LABELS } from "../../shared/page-types";

export const HEALTH_CONFLICT_LABELS: Record<string, string> = {
  version_variant: "版本变体",
  duplicate_topic: "重复主题",
};

export const HEALTH_STALE_LABELS: Record<string, string> = {
  valid_until_expired: "有效期已过",
  inactive_long: "长期未更新",
};

export const HEALTH_BASELINE_LABELS: Record<string, string> = {
  unchanged: "一致",
  changed: "已变化",
  not_imported: "尚未导入",
};
