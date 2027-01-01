/**
 * 知识包管理持久化与运行期管理器单测（FR-59）：覆盖失效、审计尾部、启用/停用/重新导入与索引撤销。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileGuard } from "../../src/stores/file-guard";
import {
  appendPackAudit,
  buildPackInfo,
  loadPackOverrides,
  packAdminFiles,
  readPackAudit,
  savePackOverride,
} from "../../src/host/pack-admin";
import { createStoragePackManager } from "../../src/host/storage-pack-manager";
import { UiOpError } from "../../src/host/ops-errors";
import type { AnicWikiPackConfig } from "../../src/shared/storage-config";

const tempDirs: string[] = [];
const STARTER = path.join(process.cwd(), "packs", "starter");
afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function makeDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-pack-"));
  tempDirs.push(dir);
  await fs.mkdir(path.join(dir, "derived"), { recursive: true });
  await fs.cp(STARTER, path.join(dir, "packs", "starter"), { recursive: true });
  return dir;
}

const CONFIG: AnicWikiPackConfig = {
  id: "anic-wiki.starter",
  source: "local-dir",
  ref: "packs/starter",
  enabled: true,
};

describe("pack admin state and audit", () => {
  it("persists overrides, clears them when back to baseline and drops stale config entries", async () => {
    const dir = await makeDir();
    const guard = new FileGuard([dir]);
    const lock = path.join(dir, "packs.lock.json");
    expect((await loadPackOverrides(guard, lock, [CONFIG])).size).toBe(0);

    const disabled = await savePackOverride(guard, lock, [CONFIG], CONFIG.id, false, "t1");
    expect(disabled.get(CONFIG.id)).toBe(false);
    const state = JSON.parse(await fs.readFile(packAdminFiles(lock).stateFile, "utf8"));
    expect(state.overrides[CONFIG.id]).toMatchObject({ enabled: false, baseEnabled: true });

    // 宿主配置变更（enabled=false）后覆盖失效，由配置为准
    expect((await loadPackOverrides(guard, lock, [{ ...CONFIG, enabled: false }])).size).toBe(0);

    // 回到配置基线时删除覆盖
    const restored = await savePackOverride(guard, lock, [CONFIG], CONFIG.id, true, "t2");
    expect(restored.size).toBe(0);
    const after = JSON.parse(await fs.readFile(packAdminFiles(lock).stateFile, "utf8"));
    expect(after.overrides).toEqual({});
  });

  it("keeps latest 20 audit entries in reverse order and tolerates corrupt audit file", async () => {
    const dir = await makeDir();
    const guard = new FileGuard([dir]);
    const lock = path.join(dir, "packs.lock.json");
    for (let i = 0; i < 25; i += 1) {
      await appendPackAudit(guard, lock, {
        ts: `2026-12-22T00:00:${String(i).padStart(2, "0")}.000Z`,
        action: "disable",
        packId: CONFIG.id,
        ok: true,
        detail: `d${i}`,
      });
    }
    const tail = await readPackAudit(guard, lock);
    expect(tail).toHaveLength(20);
    expect(tail[0]?.detail).toBe("d24");
    expect(tail[19]?.detail).toBe("d5");
    const stored = JSON.parse(await fs.readFile(packAdminFiles(lock).auditFile, "utf8"));
    expect(stored).toHaveLength(25);

    await fs.writeFile(packAdminFiles(lock).auditFile, "{not-json", "utf8");
    expect(await readPackAudit(guard, lock)).toEqual([]);
  }, 20_000);

  it("builds pack info states for disabled, pending, ok and failed", () => {
    expect(buildPackInfo(CONFIG, undefined, false, "1.2.0")).toMatchObject({
      status: "disabled",
      overridden: true,
      enabled: false,
      version: "1.2.0",
      reason: "disabled",
    });
    expect(buildPackInfo(CONFIG, undefined, true).status).toBe("pending");
    expect(
      buildPackInfo(
        CONFIG,
        {
          id: CONFIG.id,
          version: "1.0.0",
          source: "local-dir",
          ok: true,
          entries: 8,
          imported: 8,
          replaced: 0,
          unchanged: 0,
          failed: 0,
        },
        true,
      ),
    ).toMatchObject({ status: "ok", entries: 8, overridden: false });
    expect(
      buildPackInfo(
        CONFIG,
        {
          id: CONFIG.id,
          source: "local-dir",
          ok: false,
          entries: 0,
          imported: 0,
          replaced: 0,
          unchanged: 0,
          failed: 1,
          reason: "AW_PACK_INVALID",
        },
        true,
      ),
    ).toMatchObject({ status: "failed", reason: "AW_PACK_INVALID" });
  });
});

describe("storage pack manager", () => {
  function setup(dir: string, overrides: Record<string, unknown> = {}) {
    const guard = new FileGuard([dir]);
    const packDocs = [
      {
        docId: "pack-doc-1",
        sourceType: "pack",
        sourceMeta: { packId: CONFIG.id },
        kbId: "general",
      },
      {
        docId: "manual-doc",
        sourceType: "file",
        kbId: "general",
      },
    ];
    const index = {
      listDocuments: vi.fn(async () => [...packDocs]),
      deleteDocument: vi.fn(async (docId: string) => docId === "pack-doc-1"),
    };
    const importer = {
      planSyntheticImport: vi.fn(async (input: { docId: string }) => ({
        kind: "new",
        docId: input.docId,
      })),
      executeImport: vi.fn(async () => ({ outcome: "imported" })),
    };
    const dynamic = new Set<string>();
    const deps = {
      guard,
      cwd: dir,
      packsLockFile: path.join(dir, "packs.lock.json"),
      cacheDir: path.join(dir, "derived"),
      getPacks: () => [CONFIG] as readonly AnicWikiPackConfig[],
      getImporter: () => importer as never,
      getIndex: () => index as never,
      now: () => new Date("2026-12-22T08:00:00.000Z"),
      warn: vi.fn(),
      setDynamic: (key: string, on: boolean) => {
        if (on) dynamic.add(key);
        else dynamic.delete(key);
      },
      getDynamic: () => [...dynamic],
      ...overrides,
    };
    return { manager: createStoragePackManager(deps as never), deps, index, importer };
  }

  it("imports packs, disables removes only pack docs, reimports on enable, and audits", async () => {
    const dir = await makeDir();
    const { manager, index, importer } = setup(dir);
    const summary = await manager.importPacks();
    expect(summary.imported).toBe(13);
    expect(importer.executeImport).toHaveBeenCalledTimes(13);
    let snap = await manager.snapshot();
    expect(snap.packs[0]).toMatchObject({
      id: CONFIG.id,
      status: "ok",
      entries: 13,
      enabled: true,
      overridden: false,
    });

    snap = await manager.manage("disable", CONFIG.id);
    expect(snap.packs[0]).toMatchObject({
      status: "disabled",
      enabled: false,
      overridden: true,
      configuredEnabled: true,
    });
    expect(index.deleteDocument).toHaveBeenCalledTimes(1);
    expect(index.deleteDocument).toHaveBeenCalledWith("pack-doc-1");
    expect(snap.audit[0]).toMatchObject({ action: "disable", packId: CONFIG.id, ok: true });
    expect(snap.audit[0]?.detail).toContain("移除 1 篇");

    await expect(manager.manage("reimport", CONFIG.id)).rejects.toMatchObject({
      code: "pack_disabled",
      status: 400,
    });
    let afterFail = await manager.snapshot();
    expect(afterFail.audit[0]).toMatchObject({
      action: "reimport",
      ok: false,
      detail: "pack_disabled",
    });

    snap = await manager.manage("enable", CONFIG.id);
    expect(snap.packs[0]).toMatchObject({
      status: "ok",
      enabled: true,
      overridden: false,
    });
    expect(snap.audit[0]).toMatchObject({ action: "enable", ok: true });

    snap = await manager.manage("reimport", CONFIG.id);
    expect(snap.audit[0]).toMatchObject({ action: "reimport", ok: true });
    expect(snap.audit[0]?.detail).toContain("导入 13");
    afterFail = snap;
    expect(afterFail.degraded).toEqual([]);
  }, 30_000);

  it("rejects unknown pack and serializes concurrent actions", async () => {
    const dir = await makeDir();
    const { manager } = setup(dir);
    await expect(manager.manage("disable", "missing.pack")).rejects.toBeInstanceOf(UiOpError);
    const results = await Promise.all([
      manager.manage("disable", CONFIG.id),
      manager.manage("enable", CONFIG.id),
    ]);
    expect(results[1]?.packs[0]?.enabled).toBe(true);
    const snap = await manager.snapshot();
    expect(snap.audit.map((a) => a.action).slice(0, 2)).toEqual(["enable", "disable"]);
    expect(
      snap.audit.some((a) => a.action === "disable" && !a.ok && a.detail === "pack_not_found"),
    ).toBe(true);
  }, 30_000);

  it("persists overrides across manager instances and drops stale overrides", async () => {
    const dir = await makeDir();
    const first = setup(dir);
    await first.manager.manage("disable", CONFIG.id);
    const second = setup(dir);
    const persisted = await second.manager.snapshot();
    expect(persisted.packs[0]).toMatchObject({ enabled: false, overridden: true });
    const third = setup(dir, {
      getPacks: () => [{ ...CONFIG, enabled: false }] as readonly AnicWikiPackConfig[],
    });
    const stale = await third.manager.snapshot();
    expect(stale.packs[0]).toMatchObject({ enabled: false, overridden: false });
  });
});
