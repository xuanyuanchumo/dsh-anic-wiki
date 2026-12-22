/**
 * 工作台存储维护共享 DTO、守卫与请求校验（L0 纯函数）：重建索引、提交、同步、导出备份。
 * 职责：Host 与 Client 共用白名单结构；校验 POST 请求体（未知键/类型/动作）。
 * 边界：零 Node/DOM/engines 依赖；不访问文件/网络；不抛异常；不包含本地路径或远端地址字段。
 * 失败模式：非法输入返回 ok=false；守卫拒绝不符合合约的响应对象。
 * 质量属性：FR-61、SEC-06、COMPAT-02、MNT-01。
 */
export const MAINTENANCE_ACTIONS = ["rebuild", "commit", "sync", "backup"] as const;
export type MaintenanceAction = (typeof MAINTENANCE_ACTIONS)[number];
export const MAINTENANCE_ACTION_LABELS: Readonly<Record<MaintenanceAction, string>> = {
  rebuild: "重建索引",
  commit: "提交 Git",
  sync: "同步远端",
  backup: "导出备份",
};
const MAINTENANCE_ACTION_SET: ReadonlySet<string> = new Set(MAINTENANCE_ACTIONS);
const AUDIT_MAX_RETURN = 20;
const CODE_RE = /^[A-Za-z][A-Za-z0-9_.-]{1,63}$/;
const DETAIL_MAX_CHARS = 400;

export interface MaintenanceCapabilitiesDto {
  rebuild: boolean;
  commit: boolean;
  sync: boolean;
  backup: boolean;
}

export interface MaintenanceAuditDto {
  ts: string;
  action: MaintenanceAction;
  ok: boolean;
  detail: string;
  durationMs: number;
  code?: string;
}

export interface MaintenanceDto {
  mode: "local" | "git";
  capabilities: MaintenanceCapabilitiesDto;
  audit: MaintenanceAuditDto[];
  degraded: string[];
}

export interface MaintenanceRunDto {
  ok: boolean;
  action: MaintenanceAction;
  ts: string;
  durationMs: number;
  detail: string;
  code?: string;
  maintenance: MaintenanceDto;
}

export interface MaintenanceRequestDto {
  action: MaintenanceAction;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isStr(v: unknown): v is string {
  return typeof v === "string";
}
function isBool(v: unknown): v is boolean {
  return typeof v === "boolean";
}
function isStrArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(isStr);
}
function isAction(v: unknown): v is MaintenanceAction {
  return isStr(v) && MAINTENANCE_ACTION_SET.has(v);
}
function isDuration(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

export function isMaintenanceAction(v: unknown): v is MaintenanceAction {
  return isAction(v);
}

export function isMaintenanceAuditDto(v: unknown): v is MaintenanceAuditDto {
  if (!isObj(v) || !isStr(v.ts) || !isAction(v.action) || !isBool(v.ok)) return false;
  if (!isStr(v.detail) || v.detail.length > DETAIL_MAX_CHARS || !isDuration(v.durationMs)) {
    return false;
  }
  if (v.code !== undefined && (!isStr(v.code) || !CODE_RE.test(v.code))) return false;
  return true;
}

export function isMaintenanceDto(v: unknown): v is MaintenanceDto {
  if (!isObj(v) || (v.mode !== "local" && v.mode !== "git")) return false;
  const caps = v.capabilities;
  if (
    !isObj(caps) ||
    !isBool(caps.rebuild) ||
    !isBool(caps.commit) ||
    !isBool(caps.sync) ||
    !isBool(caps.backup)
  ) {
    return false;
  }
  if (!Array.isArray(v.audit) || v.audit.length > AUDIT_MAX_RETURN) return false;
  if (!v.audit.every(isMaintenanceAuditDto)) return false;
  return isStrArray(v.degraded) && v.degraded.length <= 20;
}

export function isMaintenanceRunDto(v: unknown): v is MaintenanceRunDto {
  if (!isObj(v) || !isBool(v.ok) || !isAction(v.action)) return false;
  if (!isStr(v.ts) || !isStr(v.detail) || v.detail.length > DETAIL_MAX_CHARS) return false;
  if (!isDuration(v.durationMs)) return false;
  if (v.code !== undefined && (!isStr(v.code) || !CODE_RE.test(v.code))) return false;
  return isMaintenanceDto(v.maintenance);
}

/** 校验维护请求：仅允许 { action }，拒绝未知键、未知动作与多余字段。 */
export function validateMaintenanceRequest(raw: unknown): {
  ok: boolean;
  value?: MaintenanceRequestDto;
} {
  if (!isObj(raw) || Object.keys(raw).some((k) => k !== "action")) return { ok: false };
  if (!isAction(raw.action)) return { ok: false };
  return { ok: true, value: { action: raw.action } };
}
