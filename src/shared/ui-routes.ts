/**
 * UI 路由表与路由类型（从 dto 拆出以控制单文件规模）。
 * 职责：只读/受控写路由的路径常量与类型；供 Host 路由与 Client api 共用同一份路径定义。
 * 边界：L0 纯常量；不依赖 Node/DOM/宿主。
 * 质量属性：MNT-01、FR-28。
 */

/** 插件 API 子路由（相对 routePrefix；Host 注册与 Client 调用都从这里取）。 */
export const UI_ROUTES = {
  status: "/status",
  search: "/search",
  recall: "/recall",
  proposals: "/proposals",
  kb: "/kb",
  kbPage: "/kb/page",
  kbDocument: "/kb/document",
  kbStudy: "/kb/study",
  health: "/health",
  settings: "/settings",
  config: "/config",
  model: "/model",
  feedback: "/feedback",
} as const;

export type UiReadRoute =
  | "status"
  | "search"
  | "recall"
  | "proposals"
  | "kb"
  | "health"
  | "settings";
export type UiWriteRoute = "config" | "model" | "feedback" | "kbStudy";
export type UiRoute = keyof typeof UI_ROUTES;

/** 统一错误信封（Client 侧 api-errors 消费）。 */
export interface UiApiErrorDto {
  ok: false;
  code: string;
  text: string;
  fix: string;
}
