/**
 * 页面类型枚举（唯一真相源）。
 * 职责：定义页面类型的类型与运行时清单，供编译校验、Vault 解析、控制台守卫与 UI 共用。
 * 边界：L0 纯常量；不依赖 Node/DOM/宿主；不得在别处重复声明同一清单。
 * 失败模式：N/A（纯常量）。
 * 质量属性：MNT-01、UP-07、REL-04。
 */

/** 页面类型清单（顺序即 UI 展示与错误文案顺序）。新增类型只改这一处。 */
export const PAGE_TYPES = [
  "entity",
  "concept",
  "comparison",
  "skill",
  "project",
  "query",
  "daily",
  "other",
] as const;

export type PageTypeDto = (typeof PAGE_TYPES)[number];

/** 页面类型中文标签（唯一真相源，供客户端、工具与健康巡检共用）。 */
export const PAGE_TYPE_LABELS: Readonly<Record<PageTypeDto, string>> = Object.freeze({
  entity: "实体",
  concept: "概念",
  comparison: "对比",
  skill: "技能",
  project: "项目",
  query: "查询",
  daily: "编年史",
  other: "其他",
});

/**
 * 运行时成员判定集合（从 PAGE_TYPES 派生）。
 * 显式放宽为 ReadonlySet<string>：守卫的输入是 unknown 收窄后的任意字符串，
 * 若类型收窄为 ReadonlySet<PageTypeDto> 会迫使调用方先断言，反而削弱守卫作用。
 */
export const PAGE_TYPE_SET: ReadonlySet<string> = new Set(PAGE_TYPES);

export function isPageType(value: unknown): value is PageTypeDto {
  return typeof value === "string" && PAGE_TYPE_SET.has(value);
}
