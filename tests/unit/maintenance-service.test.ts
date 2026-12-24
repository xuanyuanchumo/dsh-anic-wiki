/**
 * 存储维护服务单测（FR-61）：能力探测、四类动作委托、失败降级、串行队列、审计持久化与路径脱敏。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileGuard } from "../../src/stores/file-guard";
import { DomainError } from "../../src/contracts/errors";
import { createMaintenanceService, maintenanceAuditFile } from "../../src/host/maintenance-service";

const NOW = new Date("2026-12-22T08:00:00.000Z");
const tempDirs: string[] = [];
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function makeStorage(over: Record<string, unknown> = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-maint-"));
  tempDirs.push(dir);
  const guard = new FileGuard([dir]);
  const status = {
    mode: "git",
    snapshotPolicy: "portable",
    packs: [],
    remote: { enabled: true, urlConfigured: true, syncMode: "manual", active: true },
    git: {
      initialized: true,
      readOnly: false,
      branch: "main",
      remoteEnabled: true,
      syncMode: "manual",
      lastSync: null,
    },
  };
  const storage = {
    paths: { dataRoot: dir, home: dir, mode: "git" },
    guard,
    status: vi.fn(async () => status),
    degraded: vi.fn(() => ["sync_network"]),
    rebuild: vi.fn(async () => ({
      scanned: 3,
      restored: 2,
      unchanged: 1,
      stale: 0,
      failed: 0,
      removed: 1,
    })),
    commit: vi.fn(async () => ({ committed: true, hash: "abcdef1234567890" })),
    sync: vi.fn(async () => ({ status: "pulled", ahead: 0, behind: 0 })),
    backup: vi.fn(async () => ({
      file: "backups/anic-wiki-backup-1.tar.gz",
      createdAt: NOW.toISOString(),
      bytes: 2048,
      sha256: "0123456789abcdef".repeat(4),
      fileCount: 4,
      totalBytes: 4096,
      counts: { pages: 1, snapshots: 1, raw: 1, other: 1 },
    })),
    ...over,
  };
  const svc = createMaintenanceService({ storage: storage as never, now: () => NOW });
  return { dir, guard, storage, svc, status };
}

describe("maintenance service snapshot", () => {
  it("derives capabilities from git/remote state and tolerates corrupt audit", async () => {
    const { dir, svc } = await makeStorage();
    let snap = await svc.snapshot();
    expect(snap.mode).toBe("git");
    expect(snap.capabilities).toEqual({ rebuild: true, commit: true, sync: true, backup: true });
    expect(snap.audit).toEqual([]);
    expect(snap.degraded).toEqual(["sync_network"]);

    await fs.writeFile(maintenanceAuditFile(dir), "{bad-json", "utf8");
    snap = await svc.snapshot();
    expect(snap.audit).toEqual([]);
  });

  it("disables sync when remote inactive and falls back when status throws", async () => {
    const inactive = await makeStorage({
      status: vi.fn(async () => ({
        mode: "git",
        snapshotPolicy: "portable",
        packs: [],
        remote: { enabled: true, urlConfigured: false, syncMode: "manual", active: false },
        git: {
          initialized: true,
          readOnly: true,
          branch: "main",
          remoteEnabled: true,
          syncMode: "manual",
          lastSync: null,
        },
      })),
    });
    const snap = await inactive.svc.snapshot();
    expect(snap.capabilities).toEqual({
      rebuild: true,
      commit: false,
      sync: false,
      backup: true,
    });

    const broken = await makeStorage({
      status: vi.fn(async () => {
        throw new Error("status failed");
      }),
    });
    const fallback = await broken.svc.snapshot();
    expect(fallback.capabilities).toEqual({
      rebuild: true,
      commit: false,
      sync: false,
      backup: true,
    });
  });
});

describe("maintenance service run", () => {
  it("runs rebuild, commit, sync and backup with bounded summaries and persisted audit", async () => {
    const { dir, storage, svc } = await makeStorage();
    const rebuild = await svc.run("rebuild");
    expect(rebuild.ok).toBe(true);
    expect(rebuild.detail).toContain("恢复 2，移除 1，未变 1");
    expect(storage.rebuild).toHaveBeenCalledTimes(1);

    const commit = await svc.run("commit");
    expect(commit.ok).toBe(true);
    expect(commit.detail).toContain("已提交 abcdef123456");
    expect(storage.commit).toHaveBeenCalledWith("anic-wiki: manual maintenance");

    const sync = await svc.run("sync");
    expect(sync.ok).toBe(true);
    expect(sync.detail).toContain("已拉取远端更新并对账索引");

    const backup = await svc.run("backup");
    expect(backup.ok).toBe(true);
    expect(backup.detail).toContain("backups/anic-wiki-backup-1.tar.gz");
    expect(backup.detail).toContain("4 个文件");
    expect(backup.maintenance.audit).toHaveLength(4);
    expect(backup.maintenance.audit[0]?.action).toBe("backup");
    expect(backup.maintenance.audit[3]?.action).toBe("rebuild");

    const raw = await fs.readFile(maintenanceAuditFile(dir), "utf8");
    expect(raw).not.toContain(dir);
    expect(raw).not.toContain(os.homedir());
    const stored = JSON.parse(raw) as Array<{ action: string; detail: string }>;
    expect(stored.map((e) => e.action)).toEqual(["rebuild", "commit", "sync", "backup"]);
    expect(stored.every((e) => !e.detail.includes(dir))).toBe(true);
  });

  it("reports unsupported actions and sync failures without calling unavailable operations", async () => {
    const { svc } = await makeStorage({
      sync: vi.fn(async () => ({
        status: "degraded",
        reason: "auth",
        code: "AW_STORAGE_SYNC_AUTH",
        attempts: 2,
      })),
    });
    const sync = await svc.run("sync");
    expect(sync.ok).toBe(false);
    expect(sync.code).toBe("AW_STORAGE_SYNC_AUTH");
    expect(sync.detail).toContain("认证失败");
    expect(sync.detail).toContain("尝试 2 次");
    expect(sync.maintenance.audit[0]).toMatchObject({
      action: "sync",
      ok: false,
      code: "AW_STORAGE_SYNC_AUTH",
    });

    const local = await makeStorage({
      status: vi.fn(async () => ({
        mode: "local",
        snapshotPolicy: "portable",
        packs: [],
        remote: { enabled: false, urlConfigured: false, syncMode: "off", active: false },
      })),
    });
    const commit = await local.svc.run("commit");
    expect(commit.ok).toBe(false);
    expect(commit.code).toBe("maintenance_unsupported");
    expect(local.storage.commit).not.toHaveBeenCalled();
  });

  it("sanitizes thrown errors and keeps audit failures non-fatal", async () => {
    const { dir, svc } = await makeStorage({
      rebuild: vi.fn(async () => {
        throw new DomainError(
          "AW_STORAGE_GIT_UNAVAILABLE",
          `git 失败：${path.join(dir, "secret-path")}`,
          "检查 git",
        );
      }),
    });
    const res = await svc.run("rebuild");
    expect(res.ok).toBe(false);
    expect(res.code).toBe("AW_STORAGE_GIT_UNAVAILABLE");
    expect(res.detail).not.toContain(dir);
    expect(res.detail).not.toContain("secret-path");

    const readOnly = await makeStorage();
    await fs.mkdir(maintenanceAuditFile(readOnly.dir), { recursive: true });
    const warn = vi.fn();
    const svc2 = createMaintenanceService({
      storage: readOnly.storage as never,
      now: () => NOW,
      warn,
    });
    const out = await svc2.run("backup");
    expect(out.ok).toBe(true);
    expect(out.maintenance.audit[0]?.action).toBe("backup");
    expect(warn).toHaveBeenCalled();
  });

  it("marks rebuild degraded on stale/failed snapshots and maps schema-too-new errors", async () => {
    const partial = await makeStorage({
      rebuild: vi.fn(async () => ({
        scanned: 2,
        restored: 1,
        unchanged: 0,
        stale: 1,
        failed: 0,
        removed: 0,
      })),
    });
    const degraded = await partial.svc.run("rebuild");
    expect(degraded.ok).toBe(false);
    expect(degraded.code).toBe("AW_DEGRADED");
    expect(degraded.detail).toContain("失效 1");

    const tooNew = await makeStorage({
      rebuild: vi.fn(async () => {
        throw new DomainError("AW_STORAGE_SCHEMA_TOO_NEW", "schema", "upgrade");
      }),
    });
    const blocked = await tooNew.svc.run("rebuild");
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe("AW_STORAGE_SCHEMA_TOO_NEW");
    expect(blocked.detail).toContain("只读降级");
  });

  it("serializes concurrent maintenance runs in call order", async () => {
    const order: string[] = [];
    let finishRebuild = (): void => undefined;
    const gate = new Promise<void>((resolve) => {
      finishRebuild = resolve;
    });
    const { svc } = await makeStorage({
      rebuild: vi.fn(async () => {
        order.push("rebuild:start");
        await gate;
        order.push("rebuild:end");
        return { scanned: 0, restored: 0, unchanged: 0, stale: 0, failed: 0, removed: 0 };
      }),
      backup: vi.fn(async () => {
        order.push("backup:start");
        return {
          file: "backups/b.tar.gz",
          createdAt: NOW.toISOString(),
          bytes: 10,
          sha256: "a".repeat(64),
          fileCount: 1,
          totalBytes: 10,
          counts: { pages: 0, snapshots: 0, raw: 0, other: 1 },
        };
      }),
    });
    const first = svc.run("rebuild");
    const second = svc.run("backup");
    await vi.waitFor(() => expect(order).toContain("rebuild:start"));
    expect(order).toEqual(["rebuild:start"]);
    finishRebuild();
    const [a, b] = await Promise.all([first, second]);
    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    expect(order).toEqual(["rebuild:start", "rebuild:end", "backup:start"]);
  });

  it("keeps only the latest 20 audit entries in snapshots", async () => {
    const { svc, storage } = await makeStorage();
    for (let i = 0; i < 22; i += 1) await svc.run("backup");
    const snap = await svc.snapshot();
    expect(snap.audit).toHaveLength(20);
    expect(storage.backup).toHaveBeenCalledTimes(22);
  });
});
