/**
 * 宿主设置页适配（FR-22）：经 ctx.get('settings') 注册自动设置页策略。
 * 职责：按 DSH `settings.configure({ auto: true })` 契约声明设置页展示并返回 disposer。
 * 边界：不传 schema/初始值/scope；不直接访问 ctx.settings 属性；不写配置文件。
 * 失败模式：服务缺失返回 unsupported；configure 抛错返回 error 并记录日志。
 *
 * 幂等语义（ANIC-69）：宿主对同一 plugin instance 的二次 configure 是 fail-loud
 * （`Settings presentation is already configured for this plugin instance`）。
 * 热重载/重复 apply 时这不是"能力缺失"，而是"已经配置过"，必须区分：
 *   - 已配置过 → 返回 configured:true 且 dispose 为空操作（旧 registration 由宿主随旧 fiber 回收）
 *   - 真缺失/真异常 → configured:false + error，由调用方记 degraded
 * 否则会把热重载误报为设置页降级。
 * 质量属性：FR-22、COMPAT-02、MNT-01、REL-05。
 */
import { getService, type HostLogger } from "./ctx-get";

export interface SettingsConfigureResult {
  configured: boolean;
  error?: string;
  /** true 表示本次是"复用既有配置"而非新注册（用于避免重复 dispose 掉别人的 registration）。 */
  reused?: boolean;
  dispose: () => void;
}

/** 宿主"已配置"错误的稳定识别：只认语义关键词，不依赖具体错误类。 */
function isAlreadyConfigured(message: string): boolean {
  const m = message.toLowerCase();
  return m.includes("already configured") || m.includes("already been configured");
}

/** 已成功配置的 ctx 记录：disposed 后允许重新 configure（宿主会因重复注册抛错）。 */
interface SettingsRegistration {
  dispose: () => void;
  disposed: boolean;
}
const registrations = new WeakMap<object, SettingsRegistration>();

export function configureSettings(ctx: unknown, logger?: HostLogger): SettingsConfigureResult {
  const settings = getService(ctx, "settings");
  if (!settings || typeof settings.configure !== "function") {
    return { configured: false, dispose: () => undefined };
  }
  const ctxKey =
    ctx !== null && (typeof ctx === "object" || typeof ctx === "function")
      ? (ctx as object)
      : undefined;
  const existing = ctxKey ? registrations.get(ctxKey) : undefined;
  if (existing && !existing.disposed) {
    // 同一 ctx 上已有存活注册（重复 apply / 热重载未卸载）：复用，不再调用宿主（否则必抛）。
    return { configured: true, reused: true, dispose: () => undefined };
  }
  try {
    const d = settings.configure({ auto: true });
    const hostDispose = typeof d === "function" ? (d as () => void) : () => undefined;
    const entry: SettingsRegistration = {
      disposed: false,
      dispose: () => {
        if (entry.disposed) return;
        entry.disposed = true;
        hostDispose();
      },
    };
    if (ctxKey) registrations.set(ctxKey, entry);
    return { configured: true, dispose: entry.dispose };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (isAlreadyConfigured(message)) {
      // 宿主侧已有注册（可能来自未清理干净的上一次实例）：视为已配置，不记降级。
      logger?.info?.(`anic-wiki: settings 已由既有实例配置，复用而不重复注册`);
      const entry: SettingsRegistration = { disposed: false, dispose: () => undefined };
      if (ctxKey) registrations.set(ctxKey, entry);
      return { configured: true, reused: true, dispose: () => undefined };
    }
    logger?.warn?.(`anic-wiki: settings.configure 失败（已降级）：${message}`);
    return { configured: false, error: message, dispose: () => undefined };
  }
}
