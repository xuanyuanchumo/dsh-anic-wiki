/**
 * 知识包管理持久化（受控写）：运行期启用/停用覆盖状态与审计事件（JSON 原子写，大小与条数上限）。
 * 职责：读写 packs.state.json / packs.audit.json；与 host 配置 storage.packs 基线对齐（配置变更优先）。
 * 边界：只读写数据根下的两个状态文件；不修改宿主配置文件、不删除知识包源、不写 Vault。
 * 失败模式：状态/审计文件损坏或超限时按空状态降级，不抛异常；写入走 FileGuard 原子写。
 * 质量属性：FR-59、SEC-02、SEC-03、REL-05、OBS-02。
 */
import path from "node:path";
import type { AnicWikiPackConfig } from "../shared/storage-config";
import { PACK_ID_RE, type PackAuditDto, type PackInfoDto } from "../shared/ops-dto";
import type { FileGuard } from "../stores/file-guard";
import type { PackStatus } from "./pack-loader";

export const PACK_ACTIONS = ["enable", "disable", "reimport"] as const;
export type PackAction = (typeof PACK_ACTIONS)[number];

export interface PackOverrideRecord {
  enabled: boolean;
  baseEnabled: boolean;
  updatedAt: string;
}

interface PacksStateFile {
  schemaVersion: 1;
  overrides: Record<string, PackOverrideRecord>;
}

const STATE_MAX_BYTES = 32 * 1024;
const AUDIT_MAX_BYTES = 64 * 1024;
const AUDIT_RETURN_MAX = 20;
const AUDIT_STORE_MAX = 100;

export function packAdminFiles(packsLockFile: string): { stateFile: string; auditFile: string } {
  const dir = path.dirname(packsLockFile);
  return {
    stateFile: path.join(dir, "packs.state.json"),
    auditFile: path.join(dir, "packs.audit.json"),
  };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseState(text: string | undefined): Record<string, PackOverrideRecord> {
  if (!text) return {};
  try {
    const raw: unknown = JSON.parse(text);
    if (!isRecord(raw) || raw.schemaVersion !== 1 || !isRecord(raw.overrides)) return {};
    const out: Record<string, PackOverrideRecord> = {};
    for (const [id, value] of Object.entries(raw.overrides)) {
      if (!PACK_ID_RE.test(id) || !isRecord(value)) continue;
      if (typeof value.enabled !== "boolean" || typeof value.baseEnabled !== "boolean") continue;
      const updatedAt = typeof value.updatedAt === "string" ? value.updatedAt : "";
      if (!updatedAt) continue;
      out[id] = { enabled: value.enabled, baseEnabled: value.baseEnabled, updatedAt };
    }
    return out;
  } catch {
    return {};
  }
}

async function readState(
  guard: FileGuard,
  lockFile: string,
): Promise<Record<string, PackOverrideRecord>> {
  const { stateFile } = packAdminFiles(lockFile);
  try {
    return parseState(await guard.readTextIfExists(stateFile, { maxBytes: STATE_MAX_BYTES }));
  } catch {
    return {};
  }
}

async function writeState(
  guard: FileGuard,
  lockFile: string,
  overrides: Record<string, PackOverrideRecord>,
): Promise<void> {
  const { stateFile } = packAdminFiles(lockFile);
  const sorted: Record<string, PackOverrideRecord> = {};
  for (const key of Object.keys(overrides).sort()) {
    const value = overrides[key];
    if (value) sorted[key] = value;
  }
  const payload: PacksStateFile = { schemaVersion: 1, overrides: sorted };
  await guard.atomicWrite(stateFile, `${JSON.stringify(payload, null, 2)}\n`, {
    maxBytes: STATE_MAX_BYTES,
  });
}

/**
 * 读取生效覆盖：仅保留仍存在于配置、且记录的 baseEnabled 与当前配置一致的条目
 * （宿主配置被用户修改后以配置为准，自动忽略陈旧覆盖）。
 */
export async function loadPackOverrides(
  guard: FileGuard,
  lockFile: string,
  configPacks: readonly AnicWikiPackConfig[],
): Promise<Map<string, boolean>> {
  const stored = await readState(guard, lockFile);
  const configById = new Map(configPacks.map((p) => [p.id, p]));
  const out = new Map<string, boolean>();
  for (const [id, rec] of Object.entries(stored)) {
    const cfg = configById.get(id);
    if (!cfg || cfg.enabled !== rec.baseEnabled) continue;
    out.set(id, rec.enabled);
  }
  return out;
}

/** 写入单个知识包的启用覆盖；与配置基线一致时删除覆盖（回到配置默认），返回最新生效覆盖表。 */
export async function savePackOverride(
  guard: FileGuard,
  lockFile: string,
  configPacks: readonly AnicWikiPackConfig[],
  packId: string,
  enabled: boolean,
  nowIso: string,
): Promise<Map<string, boolean>> {
  const cfg = configPacks.find((p) => p.id === packId);
  if (!cfg) throw new Error("pack_not_found");
  const stored = await readState(guard, lockFile);
  const configIds = new Set(configPacks.map((p) => p.id));
  for (const id of Object.keys(stored)) {
    if (!configIds.has(id)) delete stored[id];
  }
  if (enabled === cfg.enabled) delete stored[packId];
  else stored[packId] = { enabled, baseEnabled: cfg.enabled, updatedAt: nowIso };
  await writeState(guard, lockFile, stored);
  return loadPackOverrides(guard, lockFile, configPacks);
}

function parseAudit(text: string | undefined): PackAuditDto[] {
  if (!text) return [];
  try {
    const raw: unknown = JSON.parse(text);
    if (!Array.isArray(raw)) return [];
    const out: PackAuditDto[] = [];
    for (const item of raw.slice(-AUDIT_STORE_MAX)) {
      if (!isRecord(item)) continue;
      const { ts, action, packId, ok, detail } = item;
      if (typeof ts !== "string" || typeof packId !== "string" || typeof ok !== "boolean") continue;
      if (action !== "enable" && action !== "disable" && action !== "reimport") continue;
      if (detail !== undefined && typeof detail !== "string") continue;
      out.push({ ts, action, packId, ok, ...(detail ? { detail: detail.slice(0, 160) } : {}) });
    }
    return out;
  } catch {
    return [];
  }
}

export async function readPackAudit(guard: FileGuard, lockFile: string): Promise<PackAuditDto[]> {
  const { auditFile } = packAdminFiles(lockFile);
  try {
    const all = parseAudit(await guard.readTextIfExists(auditFile, { maxBytes: AUDIT_MAX_BYTES }));
    return all.slice(-AUDIT_RETURN_MAX).reverse();
  } catch {
    return [];
  }
}

export async function appendPackAudit(
  guard: FileGuard,
  lockFile: string,
  entry: PackAuditDto,
): Promise<PackAuditDto[]> {
  const { auditFile } = packAdminFiles(lockFile);
  let existing: PackAuditDto[] = [];
  try {
    existing = parseAudit(await guard.readTextIfExists(auditFile, { maxBytes: AUDIT_MAX_BYTES }));
  } catch {
    existing = [];
  }
  const next = [...existing, entry].slice(-AUDIT_STORE_MAX);
  try {
    await guard.atomicWrite(auditFile, `${JSON.stringify(next, null, 2)}\n`, {
      maxBytes: AUDIT_MAX_BYTES,
    });
  } catch {
    /* 审计写入失败不阻断知识包操作 */
  }
  return next.slice(-AUDIT_RETURN_MAX).reverse();
}

/** 从 packs.lock.json 读取已导入包版本（停用包仍可展示最近导入版本）。 */
export async function readPackLockVersions(
  guard: FileGuard,
  lockFile: string,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    const text = await guard.readTextIfExists(lockFile, { maxBytes: 64 * 1024 });
    if (!text) return out;
    const raw: unknown = JSON.parse(text);
    const packs = isRecord(raw) && Array.isArray(raw.packs) ? raw.packs : [];
    for (const item of packs) {
      if (!isRecord(item)) continue;
      if (typeof item.id === "string" && typeof item.version === "string") {
        out.set(item.id, item.version);
      }
    }
  } catch {
    /* 锁文件缺失/损坏不阻断列表 */
  }
  return out;
}

/** 构造知识包列表项：禁用优先标 disabled；启用但尚无导入状态标 pending。 */
export function buildPackInfo(
  cfg: AnicWikiPackConfig,
  status: PackStatus | undefined,
  effectiveEnabled: boolean,
  lockVersion?: string,
): PackInfoDto {
  const enabled = effectiveEnabled;
  const overridden = enabled !== cfg.enabled;
  const version = status?.version ?? lockVersion;
  if (!enabled) {
    return {
      id: cfg.id,
      ...(version ? { version } : {}),
      source: cfg.source,
      configuredEnabled: cfg.enabled,
      enabled: false,
      overridden,
      status: "disabled",
      entries: 0,
      imported: 0,
      replaced: 0,
      unchanged: 0,
      failed: 0,
      reason: "disabled",
    };
  }
  if (!status) {
    return {
      id: cfg.id,
      ...(version ? { version } : {}),
      source: cfg.source,
      configuredEnabled: cfg.enabled,
      enabled: true,
      overridden,
      status: "pending",
      entries: 0,
      imported: 0,
      replaced: 0,
      unchanged: 0,
      failed: 0,
    };
  }
  return {
    id: cfg.id,
    ...(version ? { version } : {}),
    source: cfg.source,
    configuredEnabled: cfg.enabled,
    enabled: true,
    overridden,
    status: status.ok ? "ok" : "failed",
    entries: status.entries,
    imported: status.imported,
    replaced: status.replaced,
    unchanged: status.unchanged,
    failed: status.failed,
    ...(status.reason ? { reason: status.reason } : {}),
  };
}
