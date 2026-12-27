/**
 * 第九轮回归：知识包受控写串行化（并发 import-packs 与 enable/disable 不得交错执行）。
 * 依据：storage-pack-manager 模块契约「提交串行队列，避免并发启停交错」。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileGuard } from "../../src/stores/file-guard";
import { createStoragePackManager } from "../../src/host/storage-pack-manager";
import type { AnicWikiPackConfig } from "../../src/shared/storage-config";

const tempDirs: string[] = [];
const STARTER = path.join(process.cwd(), "packs", "starter");

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function makeDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-r9-pack-"));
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

interface OverlapTracker {
  active: number;
  maxActive: number;
}

/** 记录导入执行的重叠情况：任一时刻并发进入 executeImport 即视为交错。 */
function makeTracker(): OverlapTracker & { executeImport: () => Promise<unknown> } {
  const tracker = { active: 0, maxActive: 0 };
  return {
    ...tracker,
    get active() {
      return tracker.active;
    },
    get maxActive() {
      return tracker.maxActive;
    },
    executeImport: async () => {
      tracker.active += 1;
      tracker.maxActive = Math.max(tracker.maxActive, tracker.active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      tracker.active -= 1;
      return { outcome: "imported" };
    },
  } as OverlapTracker & { executeImport: () => Promise<unknown> };
}

describe("pack manager write serialization (round 9)", () => {
  it("serializes a standalone import against a concurrent enable so imports never interleave", async () => {
    const dir = await makeDir();
    const guard = new FileGuard([dir]);
    const tracker = makeTracker();
    const importer = {
      planSyntheticImport: vi.fn(async (input: { docId: string }) => ({
        kind: "new",
        docId: input.docId,
      })),
      executeImport: tracker.executeImport,
    };
    const index = {
      listDocuments: vi.fn(async () => []),
      deleteDocument: vi.fn(async () => false),
    };
    const manager = createStoragePackManager({
      guard,
      cwd: dir,
      packsLockFile: path.join(dir, "packs.lock.json"),
      cacheDir: path.join(dir, "derived"),
      getPacks: () => [CONFIG],
      getImporter: () => importer as never,
      getIndex: () => index as never,
      now: () => new Date("2026-12-27T08:00:00.000Z"),
      warn: vi.fn(),
      setDynamic: vi.fn(),
      getDynamic: () => [],
    } as never);

    // 独立的 import-packs（工具/启动路径）与受控写 enable 同时发起时不得交错。
    await Promise.all([manager.importPacks(), manager.manage("enable", CONFIG.id)]);
    expect(tracker.maxActive).toBe(1);
  }, 30_000);

  it("keeps serializing manage actions themselves (two enables never overlap)", async () => {
    const dir = await makeDir();
    const guard = new FileGuard([dir]);
    const tracker = makeTracker();
    const importer = {
      planSyntheticImport: vi.fn(async (input: { docId: string }) => ({
        kind: "new",
        docId: input.docId,
      })),
      executeImport: tracker.executeImport,
    };
    const index = {
      listDocuments: vi.fn(async () => []),
      deleteDocument: vi.fn(async () => false),
    };
    const manager = createStoragePackManager({
      guard,
      cwd: dir,
      packsLockFile: path.join(dir, "packs.lock.json"),
      cacheDir: path.join(dir, "derived"),
      getPacks: () => [CONFIG],
      getImporter: () => importer as never,
      getIndex: () => index as never,
      now: () => new Date("2026-12-27T08:00:00.000Z"),
      warn: vi.fn(),
      setDynamic: vi.fn(),
      getDynamic: () => [],
    } as never);

    await Promise.all([manager.manage("enable", CONFIG.id), manager.manage("enable", CONFIG.id)]);
    expect(tracker.maxActive).toBe(1);
  }, 30_000);
});
