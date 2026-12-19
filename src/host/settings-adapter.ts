/**
 * 宿主设置页适配（FR-22）：经 ctx.get('settings') 注册自动设置页策略。
 * 职责：按 DSH 0.3.0-rc.4 `settings.configure({ auto: true })` 契约声明设置页展示并返回 disposer。
 * 边界：不传 schema/初始值/scope；不直接访问 ctx.settings 属性；不写配置文件。
 * 失败模式：服务缺失返回 unsupported；configure 抛错返回 error 并记录日志。
 * 质量属性：FR-22、COMPAT-02、MNT-01。
 */
import { getService, type HostLogger } from "./ctx-get";

export interface SettingsConfigureResult {
  configured: boolean;
  error?: string;
  dispose: () => void;
}

export function configureSettings(ctx: unknown, logger?: HostLogger): SettingsConfigureResult {
  const settings = getService(ctx, "settings");
  if (!settings || typeof settings.configure !== "function") {
    return { configured: false, dispose: () => undefined };
  }
  try {
    const d = settings.configure({ auto: true });
    return {
      configured: true,
      dispose: typeof d === "function" ? (d as () => void) : () => undefined,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger?.warn?.(`anic-wiki: settings.configure 失败（已降级）：${message}`);
    return { configured: false, error: message, dispose: () => undefined };
  }
}
