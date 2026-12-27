/**
 * 客户端槽位注册基础：slot entry 声明感知注册、幂等 disposer 包装与 layout 解析。
 * 边界：只调用 ctx.slots / 可选 ctx.get('layout')；不访问 DOM/存储；不 import node:* 或 @deepseek-ai/*。
 * 失败模式：单槽位注册异常返回 {ok:false} 并 WARN；释放回调始终执行一次。
 * 质量属性：FR-28、COMPAT-02、SEC-06、REL-05、MNT-01。
 */
import type { ComponentType } from "react";
import { captureDisposer, errorText, warn, type MaybeDisposer } from "./register-utils";
import type { ClientLayoutService, ClientPluginContext } from "./types";

export interface RegistrationResult {
  ok: boolean;
  dispose?: MaybeDisposer;
}

export function resolveLayout(ctx: ClientPluginContext): ClientLayoutService | undefined {
  try {
    const viaGet = typeof ctx.get === "function" ? ctx.get("layout") : undefined;
    const candidate = viaGet ?? ctx.layout;
    return candidate !== null && typeof candidate === "object"
      ? (candidate as ClientLayoutService)
      : undefined;
  } catch {
    return undefined;
  }
}

/** 注册单个 slot entry：优先声明感知的 slots.inject，返回包装后的幂等 disposer。 */
export function registerSlotEntry(
  ctx: ClientPluginContext,
  entry: Record<string, unknown>,
  component: ComponentType<never>,
  release?: () => void,
): RegistrationResult {
  const slots = ctx.slots;
  if (!slots || typeof slots !== "object" || typeof slots.register !== "function") {
    release?.();
    return { ok: false };
  }
  const wrap =
    (hostDisposer: MaybeDisposer): (() => void) =>
    () => {
      try {
        hostDisposer?.();
      } finally {
        release?.();
      }
    };
  try {
    const register = () => slots.register!(entry, component);
    if (typeof slots.inject === "function") {
      const d = captureDisposer(slots.inject(String(entry.name), register));
      return { ok: true, dispose: wrap(d) };
    }
    const d = captureDisposer(register());
    return { ok: true, dispose: wrap(d) };
  } catch (err) {
    release?.();
    warn(ctx, `anic-wiki: 客户端槽位 ${String(entry.name)} 注册失败：${errorText(err)}`);
    return { ok: false };
  }
}
