/**
 * 知识库视图展示元数据：知识库卡片图标与页面类型中文标签（面板与只读页面查看器共用）。
 */
import type { PageTypeDto } from "../../shared/dto";
import type { IconName } from "./Icon";

export const KB_ICONS: Record<string, IconName> = {
  general: "general",
  experience: "experience",
  project: "project",
  custom: "custom",
};

export const PAGE_TYPE_LABELS: Record<PageTypeDto, string> = {
  entity: "实体",
  concept: "概念",
  comparison: "对比",
  project: "项目",
  query: "查询",
  daily: "编年史",
  other: "其他",
};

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
