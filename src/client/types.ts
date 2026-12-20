/**
 * 客户端 Cordis 槽位上下文类型（注册与辅助模块共享）。
 * 边界：仅类型声明；不 import DSH 内部包或 node:*。
 * 质量属性：COMPAT-02、MNT-01。
 */
import type { ComponentType } from "react";

/** DSH 客户端 Cordis 服务依赖；layout 作为可选服务经 ctx.get 读取，缺失时不阻断。 */
export const inject = ["slots"] as const;

export interface ClientSlotsService {
  inject?(slot: string, factory: () => unknown): unknown;
  register?(entry: Record<string, unknown>, component: ComponentType<never>): unknown;
}

export interface ClientLayoutService {
  selectPanel?(panelId: string | null): void;
}

export interface ClientPluginContext {
  slots?: ClientSlotsService;
  layout?: ClientLayoutService;
  effect?(fn: () => unknown, label?: string): unknown;
  logger?: { warn?(message: string): void };
  get?(name: string): unknown;
  [key: string]: unknown;
}
