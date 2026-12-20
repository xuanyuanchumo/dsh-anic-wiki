/**
 * 宿主设置命名空间发现与可写性判断（受控设置服务协作模块）。
 * 职责：从 settings.describe({redactSecrets:true}) 中识别本插件命名空间并判断部署可写性。
 * 边界：只读 describe；不打印/返回配置值或凭据，不修改宿主设置。
 * 失败模式：服务缺失/describe 抛错返回 settings_unavailable；找不到命名空间返回 namespace_missing。
 * 质量属性：FR-31、COMPAT-02、SEC-03。
 */
import { getService } from "./ctx-get";

export type NamespaceReason =
  | "ok"
  | "settings_unavailable"
  | "namespace_missing"
  | "settings_readonly";

export interface NamespaceLookup {
  descriptor?: any;
  writable: boolean;
  reason: NamespaceReason;
}

/** 宿主 settings.describe 中匹配本插件命名空间：优先 id 含 anic-wiki，其次按可辨识配置形状。 */
function looksLikeAnicWikiValue(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  return (
    typeof rec.compilation === "object" &&
    rec.compilation !== null &&
    typeof rec.knowledgeBases === "object" &&
    rec.knowledgeBases !== null &&
    typeof rec.recall === "object" &&
    rec.recall !== null &&
    typeof rec.governance === "object" &&
    rec.governance !== null &&
    typeof rec.ui === "object" &&
    rec.ui !== null
  );
}

export function readSettingsService(ctx: unknown): any {
  return getService(ctx, "settings");
}

export function findNamespace(settings: any): NamespaceLookup {
  if (!settings) return { writable: false, reason: "settings_unavailable" };
  let described: unknown;
  try {
    if (typeof settings.describe !== "function") {
      return { writable: false, reason: "settings_unavailable" };
    }
    described = settings.describe({ redactSecrets: true });
  } catch {
    return { writable: false, reason: "settings_unavailable" };
  }
  if (!Array.isArray(described)) return { writable: false, reason: "namespace_missing" };
  const candidates = described.filter((item): item is Record<string, any> => {
    if (!item || typeof item !== "object") return false;
    const rec = item as Record<string, any>;
    const ns = typeof rec.ns === "string" ? rec.ns.toLowerCase() : "";
    return ns.includes("anic-wiki") || looksLikeAnicWikiValue(rec.value);
  });
  if (candidates.length === 0) return { writable: false, reason: "namespace_missing" };
  const exact = candidates.find((item) => item.ns === "dsh-anic-wiki");
  const descriptor = exact ?? candidates[0];
  if (!descriptor || typeof descriptor.ns !== "string" || typeof descriptor.revision !== "number") {
    return { writable: false, reason: "namespace_missing" };
  }
  if (typeof settings.update !== "function") {
    return { descriptor, writable: false, reason: "settings_unavailable" };
  }
  // describe 只返回当前可见条目；可写性由宿主部署事实决定，缺失时按只读处理。
  if (described.length === 0) return { descriptor, writable: false, reason: "settings_readonly" };
  return { descriptor, writable: true, reason: "ok" };
}

/** 从宿主 settings 描述符的可写性信号判断（不暴露内部路径）。 */
export function isWritableDescribe(settings: any, descriptor: any): boolean {
  try {
    const anySettings = settings as Record<string, unknown>;
    if (typeof anySettings.writable === "boolean" && !anySettings.writable) return false;
    if (descriptor && descriptor.writable === false) return false;
    return true;
  } catch {
    return false;
  }
}
