/**
 * 存储维护服务（FR-61）：重建索引、提交 git、同步远端、导出备份的受控运维操作与持久化审计。
 * 职责：按存储能力校验动作、串行执行、生成受限摘要、将最近 100 条审计写入数据根 maintenance.audit.json。
 * 边界：不接受任意路径/命令/提交信息；不修改宿主配置；不泄露绝对路径、远端 URL 或原始错误文本。
 * 失败模式：能力不足/操作失败返回 ok=false 并记录失败审计；审计文件损坏或写入失败时降级为空/内存快照。
 * 质量属性：FR-61、SEC-03、SEC-06、REL-05、OBS-02、MNT-01。
 */
import path from "node:path";
import { sanitizeInlineText, truncateSafe } from "../core/sanitize";
import type { GitSyncResult } from "../adapters/git-sync";
import type { StorageController } from "./storage-controller-types";
import {
  isMaintenanceAction,
  type MaintenanceAction,
  type MaintenanceAuditDto,
  type MaintenanceCapabilitiesDto,
  type MaintenanceDto,
  type MaintenanceRunDto,
} from "../shared/maintenance-dto";

const AUDIT_FILE = "maintenance.audit.json";
const AUDIT_MAX_BYTES = 64 * 1024;
const AUDIT_STORE_MAX = 100;
const AUDIT_RETURN_MAX = 20;
const DETAIL_MAX_CHARS = 240;
const FAILURE_DETAILS: Readonly<Record<string, string>> = {
  AW_STORAGE_REPO_CONFLICT: "当前不是 git 存储模式或仓库状态冲突",
  AW_STORAGE_GIT_UNAVAILABLE: "git 不可用或版本不受支持",
  AW_STORAGE_SYNC_CONFLICT: "远端同步冲突，需人工处理",
  AW_STORAGE_SYNC_NETWORK: "远端网络不可达",
  AW_STORAGE_SYNC_AUTH: "远端认证失败",
  AW_STORAGE_SCHEMA_TOO_NEW: "仓库协议版本过新，当前只读降级",
  AW_PATH_DENIED: "存储路径校验未通过",
  AW_DEGRADED: "存储维护操作降级失败",
};
const SYNC_STATUS_DETAILS: Readonly<Record<GitSyncResult["status"], string>> = {
  disabled: "同步未启用（远端未就绪）",
  idle: "已是最新，无远端变更",
  pushed: "已推送本地提交到远端",
  pulled: "已拉取远端更新并对账索引",
  conflict: "远端存在冲突，需人工处理",
  degraded: "同步降级失败",
  blocked: "仓库只读或分叉已阻止同步",
};
const SYNC_REASON_LABELS: Readonly<Record<string, string>> = {
  auth: "认证失败",
  network: "网络不可达",
  read_only: "仓库只读",
  dirty: "工作区存在未提交变更",
  diverged: "本地与远端分叉",
  remote_disabled: "远端未启用",
};

type MaintenanceStorage = Pick<
  StorageController,
  "paths" | "guard" | "status" | "degraded" | "rebuild" | "commit" | "sync" | "backup"
>;

export interface MaintenanceServiceDeps {
  storage: MaintenanceStorage;
  now: () => Date;
  warn?: (message: string) => void;
}

export interface MaintenanceService {
  snapshot(): Promise<MaintenanceDto>;
  run(action: MaintenanceAction): Promise<MaintenanceRunDto>;
}

interface OperationOutcome {
  ok: boolean;
  detail: string;
  code?: string;
}

interface ProbeResult {
  mode: "local" | "git";
  capabilities: MaintenanceCapabilitiesDto;
}

export function maintenanceAuditFile(dataRoot: string): string {
  return path.join(dataRoot, AUDIT_FILE);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function parseAudit(text: string | undefined): MaintenanceAuditDto[] {
  if (!text) return [];
  try {
    const raw: unknown = JSON.parse(text);
    if (!Array.isArray(raw)) return [];
    const out: MaintenanceAuditDto[] = [];
    for (const item of raw.slice(-AUDIT_STORE_MAX)) {
      if (!isRecord(item)) continue;
      const { ts, action, ok, detail, durationMs, code } = item;
      if (typeof ts !== "string" || typeof ok !== "boolean" || typeof detail !== "string") continue;
      if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) {
        continue;
      }
      if (!isMaintenanceAction(action)) continue;
      if (detail.length > DETAIL_MAX_CHARS) continue;
      if (
        code !== undefined &&
        (typeof code !== "string" || !/^[A-Za-z][A-Za-z0-9_.-]{1,63}$/.test(code))
      ) {
        continue;
      }
      out.push({
        ts,
        action,
        ok,
        detail,
        durationMs: Math.round(durationMs),
        ...(code !== undefined ? { code } : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function readAuditRaw(deps: MaintenanceServiceDeps): Promise<MaintenanceAuditDto[]> {
  try {
    const file = maintenanceAuditFile(deps.storage.paths.dataRoot);
    const text = await deps.storage.guard.readTextIfExists(file, { maxBytes: AUDIT_MAX_BYTES });
    return parseAudit(text);
  } catch {
    return [];
  }
}

async function appendAudit(
  deps: MaintenanceServiceDeps,
  entry: MaintenanceAuditDto,
): Promise<MaintenanceAuditDto[]> {
  const existing = await readAuditRaw(deps);
  const next = [...existing, entry].slice(-AUDIT_STORE_MAX);
  try {
    const file = maintenanceAuditFile(deps.storage.paths.dataRoot);
    await deps.storage.guard.atomicWrite(file, `${JSON.stringify(next, null, 2)}\n`, {
      maxBytes: AUDIT_MAX_BYTES,
    });
  } catch {
    deps.warn?.("anic-wiki: 存储维护审计写入失败，保留内存快照");
  }
  return [...next].reverse().slice(0, AUDIT_RETURN_MAX);
}

function safeCode(err: unknown): string {
  const raw = (err as { code?: unknown } | null)?.code;
  return typeof raw === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(raw) ? raw : "AW_DEGRADED";
}

function failureDetail(code: string): string {
  return FAILURE_DETAILS[code] ?? "存储维护操作失败，请查看状态与宿主日志";
}

function unsupportedDetail(action: MaintenanceAction): string {
  if (action === "commit") return "当前未启用 git 存储或仓库只读，无法提交";
  if (action === "sync") return "远端同步未启用或仓库未就绪，无法同步";
  return "当前存储不支持该维护操作";
}

function syncOutcome(result: GitSyncResult): OperationOutcome {
  const ok = result.status === "idle" || result.status === "pushed" || result.status === "pulled";
  let detail = SYNC_STATUS_DETAILS[result.status] ?? `同步状态 ${result.status}`;
  if (result.reason) {
    const label =
      SYNC_REASON_LABELS[result.reason] ??
      (/^[a-z][a-z0-9_]{0,31}$/.test(result.reason) ? result.reason : "");
    if (label && !detail.includes(label)) detail += `（${label}）`;
  }
  if (result.ahead || result.behind) {
    detail += ` · 领先 ${result.ahead ?? 0}/落后 ${result.behind ?? 0}`;
  }
  if (result.attempts && result.attempts > 1) detail += ` · 尝试 ${result.attempts} 次`;
  if (ok) return { ok: true, detail };
  const code =
    result.code ?? (result.status === "conflict" ? "AW_STORAGE_SYNC_CONFLICT" : "AW_DEGRADED");
  return { ok: false, detail, code };
}

export function createMaintenanceService(deps: MaintenanceServiceDeps): MaintenanceService {
  const probe = async (): Promise<ProbeResult> => {
    const fallbackMode: "local" | "git" = deps.storage.paths.mode === "git" ? "git" : "local";
    try {
      const st = await deps.storage.status();
      const mode = st.mode === "git" ? "git" : "local";
      const git = st.git;
      return {
        mode,
        capabilities: {
          rebuild: true,
          commit: mode === "git" && Boolean(git?.initialized) && !git?.readOnly,
          sync: Boolean(st.remote?.active),
          backup: true,
        },
      };
    } catch {
      return {
        mode: fallbackMode,
        capabilities: { rebuild: true, commit: false, sync: false, backup: true },
      };
    }
  };

  const degradedList = (): string[] => {
    try {
      return deps.storage.degraded().slice(0, 20);
    } catch {
      return [];
    }
  };

  const snapshotWith = async (audit?: MaintenanceAuditDto[]): Promise<MaintenanceDto> => {
    const probed = await probe();
    return {
      mode: probed.mode,
      capabilities: probed.capabilities,
      audit: audit ?? (await readAuditRaw(deps)).reverse().slice(0, AUDIT_RETURN_MAX),
      degraded: degradedList(),
    };
  };

  const perform = async (action: MaintenanceAction): Promise<OperationOutcome> => {
    try {
      switch (action) {
        case "rebuild": {
          const s = await deps.storage.rebuild();
          const ok = s.failed === 0 && s.stale === 0;
          return {
            ok,
            detail: `快照重建完成：恢复 ${s.restored}，移除 ${s.removed}，未变 ${s.unchanged}，失效 ${s.stale}，失败 ${s.failed}`,
            ...(!ok ? { code: "AW_DEGRADED" } : {}),
          };
        }
        case "commit": {
          const r = await deps.storage.commit("anic-wiki: manual maintenance");
          return {
            ok: true,
            detail: r.committed
              ? `已提交 ${r.hash ? r.hash.slice(0, 12) : "受管变更"}`
              : "没有待提交的受管变更",
          };
        }
        case "sync":
          return syncOutcome(await deps.storage.sync());
        case "backup": {
          const r = await deps.storage.backup();
          return {
            ok: true,
            detail: `已生成备份 ${r.file}（${r.fileCount} 个文件，${r.bytes} 字节，SHA-256 ${r.sha256.slice(0, 12)}…）`,
          };
        }
      }
    } catch (err) {
      const code = safeCode(err);
      return { ok: false, detail: failureDetail(code), code };
    }
  };

  const execute = async (action: MaintenanceAction): Promise<MaintenanceRunDto> => {
    const startedMs = deps.now().getTime();
    const probed = await probe();
    const outcome: OperationOutcome = probed.capabilities[action]
      ? await perform(action)
      : { ok: false, detail: unsupportedDetail(action), code: "maintenance_unsupported" };
    const endedMs = Math.max(startedMs, deps.now().getTime());
    const durationMs = Math.max(0, endedMs - startedMs);
    const detail = truncateSafe(
      sanitizeInlineText(outcome.detail, DETAIL_MAX_CHARS),
      DETAIL_MAX_CHARS,
      "…",
    );
    const entry: MaintenanceAuditDto = {
      ts: new Date(endedMs).toISOString(),
      action,
      ok: outcome.ok,
      detail,
      durationMs,
      ...(outcome.code ? { code: outcome.code } : {}),
    };
    const audit = await appendAudit(deps, entry);
    const maintenance = await snapshotWith(audit);
    return {
      ok: outcome.ok,
      action,
      ts: entry.ts,
      durationMs,
      detail,
      ...(outcome.code ? { code: outcome.code } : {}),
      maintenance,
    };
  };

  let chain: Promise<void> = Promise.resolve();
  return {
    snapshot: () => snapshotWith(),
    run(action) {
      const task = chain.then(() => execute(action));
      chain = task.then(
        () => undefined,
        () => undefined,
      );
      return task;
    },
  };
}
