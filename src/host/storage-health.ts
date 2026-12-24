/**
 * 存储体检只读探测：证据快照缺失/失效、packs.lock 与当前知识包漂移、仓库分叉候选。
 * 职责：只读扫描 raw/sources 与 packs.lock.json，汇总受限 DTO 供 /health 与状态面板展示。
 * 边界：不重建索引、不修复文件、不删除数据、不 fetch 网络；仅返回计数、ID 与裁剪说明。
 * 失败模式：单文件读取/解析失败计入对应问题；扫描上限内保守返回，不抛异常到健康巡检。
 * 质量属性：FR-49、FR-50、REL-05、SEC-03。
 */
import path from "node:path";
import { MAX_SOURCE_BYTES, STORAGE_HEALTH_MAX_SCAN } from "../contracts/constants";
import { sha256Hex, utf8ByteLength } from "../core/hash";
import type { FileGuard } from "../stores/file-guard";
import type { SnapshotPolicy, StorageMode } from "../shared/storage-config";
import type { StorageHealthDto } from "../shared/storage-dto";
import type { PackStatus } from "./pack-loader";
import { listRawPointerFiles, parseSnapshot } from "./snapshot-store";
import type { RuntimePaths } from "./storage-paths";

const MAX_ITEMS = 20;
const MAX_TITLE = 120;
const MAX_DETAIL = 220;

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

interface LockLike {
  id?: unknown;
  version?: unknown;
  entries?: unknown;
}

function parsePackLocks(text: string): Map<string, { version: string; entries: number }> | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const packs = (raw as { packs?: unknown }).packs;
  if (!Array.isArray(packs)) return null;
  const map = new Map<string, { version: string; entries: number }>();
  for (const item of packs) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const lock = item as LockLike;
    if (typeof lock.id !== "string" || typeof lock.version !== "string") continue;
    map.set(lock.id, {
      version: lock.version,
      entries: Array.isArray(lock.entries) ? lock.entries.length : 0,
    });
  }
  return map;
}

async function probeSnapshots(deps: { paths: RuntimePaths; guard: FileGuard }): Promise<{
  issues: StorageHealthDto["snapshotIssues"];
  missing: number;
  stale: number;
}> {
  const { paths, guard } = deps;
  const issues: StorageHealthDto["snapshotIssues"] = [];
  let missing = 0;
  let stale = 0;
  const listing = await listRawPointerFiles(guard, paths);
  const files = listing.files.slice(0, STORAGE_HEALTH_MAX_SCAN);
  const pushStale = (docId: string, title: string, detail: string): void => {
    stale += 1;
    if (issues.length < MAX_ITEMS) issues.push({ docId, title, kind: "stale", detail });
  };
  for (const entry of files) {
    const { docId, file, dir } = entry;
    let raw: Record<string, unknown>;
    try {
      const rawText = await guard.readTextIfExists(path.join(dir, file), {
        maxBytes: 512 * 1024,
      });
      if (rawText === undefined) {
        pushStale(docId, `${docId}.md`, "raw 指针文件缺失，需重新导入来源修复");
        continue;
      }
      const parsed = JSON.parse(rawText) as unknown;
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        pushStale(docId, `${docId}.md`, "raw 指针不是合法 JSON 对象，需重新导入来源修复");
        continue;
      }
      raw = parsed as Record<string, unknown>;
    } catch {
      pushStale(docId, `${docId}.md`, "raw 指针无法读取或解析，需重新导入来源修复");
      continue;
    }
    const title =
      typeof raw.sourceName === "string" && raw.sourceName.trim()
        ? clip(raw.sourceName.trim(), MAX_TITLE)
        : `${docId}.md`;
    if (raw.docId !== undefined && raw.docId !== docId) {
      pushStale(docId, title, "raw 指针 docId 与文件名不一致，索引重建将跳过该文档");
      continue;
    }
    if (raw.snapshot === undefined || raw.snapshot === null) continue;
    const snapshot = parseSnapshot(raw.snapshot, docId);
    if (!snapshot) {
      pushStale(docId, title, "快照元数据非法或路径不匹配，需重新导入来源修复");
      continue;
    }
    const snapPath = path.join(paths.sourcesDir, `${docId}.md`);
    let text = await guard
      .readTextIfExists(snapPath, { maxBytes: MAX_SOURCE_BYTES })
      .catch(() => undefined);
    if (text === undefined) {
      const legacy = path.join(paths.vaultDir, "sources", `${docId}.md`);
      if (legacy !== snapPath) {
        text = await guard
          .readTextIfExists(legacy, { maxBytes: MAX_SOURCE_BYTES })
          .catch(() => undefined);
      }
    }
    if (text === undefined) {
      missing += 1;
      if (issues.length < MAX_ITEMS) {
        issues.push({
          docId,
          title,
          kind: "missing",
          detail: "证据快照文件缺失，索引重建将跳过该文档（stale_source）",
        });
      }
      continue;
    }
    const normalized = text.replace(/\r\n/g, "\n");
    if (
      sha256Hex(normalized) !== snapshot.sha256 ||
      utf8ByteLength(normalized) !== snapshot.bytes
    ) {
      pushStale(docId, title, "证据快照哈希/字节数与元数据不一致，需重新导入来源修复");
    }
  }
  return { issues, missing, stale };
}

function probePacks(
  packs: readonly PackStatus[],
  lockText: string | undefined,
): StorageHealthDto["packDrift"] {
  const drift: StorageHealthDto["packDrift"] = [];
  let locks: Map<string, { version: string; entries: number }> | null = new Map();
  if (lockText === undefined) {
    locks = new Map();
  } else {
    locks = parsePackLocks(lockText);
    if (locks === null) {
      return [
        {
          packId: "packs.lock",
          kind: "lock_invalid",
          detail: "packs.lock.json 无法解析，建议重新执行 import-packs",
        },
      ];
    }
  }
  for (const pack of packs) {
    if (!pack.ok) {
      drift.push({
        packId: pack.id,
        ...(pack.version ? { version: pack.version } : {}),
        kind: "load_failed",
        detail: clip(`知识包加载或导入失败（${pack.reason ?? "AW_PACK_INVALID"}）`, MAX_DETAIL),
      });
      continue;
    }
    const lock = locks.get(pack.id);
    if (!lock) {
      drift.push({
        packId: pack.id,
        ...(pack.version ? { version: pack.version } : {}),
        kind: "not_recorded",
        detail: "当前运行包未记录在 packs.lock.json，建议重新执行 import-packs",
      });
      continue;
    }
    if (pack.version && lock.version !== pack.version) {
      drift.push({
        packId: pack.id,
        ...(pack.version ? { version: pack.version } : {}),
        kind: "version_changed",
        detail: clip(`运行版本 ${pack.version} 与锁定版本 ${lock.version} 不一致`, MAX_DETAIL),
      });
      continue;
    }
    if (lock.entries !== pack.entries) {
      drift.push({
        packId: pack.id,
        ...(pack.version ? { version: pack.version } : {}),
        kind: "entries_changed",
        detail: clip(`运行条目数 ${pack.entries} 与锁定条目数 ${lock.entries} 不一致`, MAX_DETAIL),
      });
    }
  }
  return drift.slice(0, MAX_ITEMS);
}

/** 执行只读存储体检；repo 由运行期结合 git 状态注入。 */
export async function probeStorageHealth(deps: {
  paths: RuntimePaths;
  guard: FileGuard;
  mode: StorageMode;
  snapshotPolicy: SnapshotPolicy;
  packs: readonly PackStatus[];
  repo?: StorageHealthDto["repo"];
}): Promise<StorageHealthDto> {
  const snapshots = await probeSnapshots({ paths: deps.paths, guard: deps.guard });
  let lockText: string | undefined;
  try {
    lockText = await deps.guard.readTextIfExists(deps.paths.packsLockFile, {
      maxBytes: 2 * 1024 * 1024,
    });
  } catch {
    lockText = undefined;
  }
  const packDrift = probePacks(deps.packs, lockText);
  const packFailed = deps.packs.filter((pack) => !pack.ok).length;
  return {
    mode: deps.mode,
    snapshotPolicy: deps.snapshotPolicy,
    summary: {
      snapshotMissing: snapshots.missing,
      snapshotStale: snapshots.stale,
      packDrift: packDrift.length,
      packFailed,
      repoDiverged: deps.repo?.diverged ?? false,
      worktreeDirty: deps.repo?.dirty ?? false,
    },
    snapshotIssues: snapshots.issues,
    packDrift,
    repo: deps.repo ?? null,
  };
}
