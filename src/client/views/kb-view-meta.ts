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
