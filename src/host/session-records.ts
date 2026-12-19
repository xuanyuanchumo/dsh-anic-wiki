/**
 * 会话治理记录与宿主版本探测辅助。
 * 职责：安全读取宿主版本；仅在宿主会话对象显式暴露记录写入方法时写脱敏记录。
 * 边界：真实 DSH 0.3 的 appendPluginRecord 属实验包接缝且禁止外部插件调用，不做动态导入或绕过；
 *   无公开写入接缝时静默返回 false，观测主通道仍是双通道 JSONL 文件；不把路径/正文写入记录。
 * 失败模式：宿主不提供写入方法或方法抛错 → 返回 false。
 * 质量属性：OBS-06、REL-05、COMPAT-05、SEC-03。
 */
import { redactObject } from "../core/redact";
import { PLUGIN_VERSION } from "../version";
import { getService } from "./ctx-get";

const HOST_VERSION_SERVICES = ["hostInfo", "app", "dsh"] as const;
const HOST_VERSION_PACKAGES = [
  "@deepseek-ai/dsh-app-boot",
  "@deepseek-ai/dsh",
  "@deepseek-ai/dsh-desktop-host",
  "@deepseek-ai/dsh-cli",
  "dsh",
] as const;
const SEMVER_LIKE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

function versionText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return SEMVER_LIKE.test(trimmed) ? trimmed : undefined;
}

/**
 * 宿主版本探测：优先公开服务，其次只读 Cordis pluginPackages 的运行时包表（含版本）；
 * 所有访问 fail-soft，不依赖未声明的内部包导入，取不到时返回 unknown。
 */
export function hostVersion(ctx: unknown): string {
  for (const key of HOST_VERSION_SERVICES) {
    const svc = getService(ctx, key);
    if (svc && typeof svc === "object") {
      const version = versionText((svc as { version?: unknown }).version);
      if (version) return version;
    }
  }
  try {
    const packages = getService(ctx, "pluginPackages") as
      | {
          resolution?: { entries?: unknown };
          packageOf?: (name: string, parent?: unknown) => unknown;
        }
      | undefined;
    if (packages && typeof packages === "object") {
      const entries = packages.resolution?.entries;
      if (Array.isArray(entries)) {
        for (const name of HOST_VERSION_PACKAGES) {
          for (const entry of entries) {
            if (entry && typeof entry === "object" && (entry as { name?: unknown }).name === name) {
              const version = versionText((entry as { version?: unknown }).version);
              if (version) return version;
            }
          }
        }
      }
      const parent = (ctx as { baseUrl?: unknown }).baseUrl;
      if (typeof packages.packageOf === "function" && typeof parent === "string") {
        for (const name of HOST_VERSION_PACKAGES) {
          const pkg = packages.packageOf(name, parent);
          if (pkg && typeof pkg === "object") {
            const version = versionText((pkg as { version?: unknown }).version);
            if (version) return version;
          }
        }
      }
    }
  } catch {
    // 内部服务形态变化或代理抛错时按未知处理，不影响激活。
  }
  return "unknown";
}

export async function defaultSaveSessionRecord(
  session: unknown,
  type: string,
  data: Record<string, unknown>,
): Promise<boolean> {
  if (!session || typeof session !== "object") return false;
  const payload = redactObject({ ...data, v: PLUGIN_VERSION }) as Record<string, unknown>;
  const target = session as {
    appendPluginRecord?: (t: string, d: unknown) => unknown;
    recordPluginEvent?: (t: string, d: unknown) => unknown;
  };
  const method =
    typeof target.appendPluginRecord === "function"
      ? target.appendPluginRecord
      : typeof target.recordPluginEvent === "function"
        ? target.recordPluginEvent
        : undefined;
  if (!method) return false;
  try {
    // 返回值可能是 seq=0，不能按真值判断；只把显式 false 视为失败。
    const result = await method.call(session, type, payload);
    return result !== false;
  } catch {
    return false;
  }
}
