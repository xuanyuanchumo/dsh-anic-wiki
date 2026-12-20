/** 页面类型枚举（DTO 与健康巡检共享叶子模块，避免 dto <-> health-dto 循环依赖）。 */
export type PageTypeDto =
  | "entity"
  | "concept"
  | "comparison"
  | "project"
  | "query"
  | "daily"
  | "other";
