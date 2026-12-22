/** 快照对账移除边界单测（FR-60）：无删除能力告警跳过、删除异常计 failed、返回 false 不计 removed。 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileGuard } from "../../src/stores/file-guard";
import { rebuildIndexFromSnapshots } from "../../src/host/snapshot-store";
import type { RuntimePaths } from "../../src/host/storage-paths";

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0))
    await fs.rm(d, { recursive: true, force: true }).catch(() => undefined);
});

async function setup(index: Record<string, unknown>, warnCalls: string[]) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "awiki-snap-rec-"));
  dirs.push(root);
  await fs.mkdir(path.join(root, "raw"), { recursive: true });
  await fs.mkdir(path.join(root, "sources"), { recursive: true });
  const guard = new FileGuard([root]);
  const paths = {
    rawDir: path.join(root, "raw"),
    sourcesDir: path.join(root, "sources"),
    vaultDir: path.join(root, "vault"),
  } as RuntimePaths;
  const stats = await rebuildIndexFromSnapshots({
    importer: {
      planSyntheticImport: async () => ({ kind: "unchanged" }),
      executeImport: async () => ({}),
    } as never,
    index: {
      listDocuments: async () => [{ docId: "aaaaaaaaaaaaaaaa", sha256: "0".repeat(64) }],
      ...index,
    } as never,
    guard,
    paths,
    warn: (m) => warnCalls.push(m),
  });
  return { stats, warnCalls };
}

describe("rebuildIndexFromSnapshots orphan removal", () => {
  it("warns and skips when the index has no deleteDocument capability", async () => {
    const warns: string[] = [];
    const { stats } = await setup({}, warns);
    expect(stats.removed).toBe(0);
    expect(stats.failed).toBe(0);
    expect(warns.some((w) => w.includes("不支持删除文档"))).toBe(true);
  });

  it("counts deletion failures as failed and keeps removed at zero", async () => {
    const warns: string[] = [];
    const { stats } = await setup(
      {
        deleteDocument: async () => {
          throw new Error("db locked");
        },
      },
      warns,
    );
    expect(stats.removed).toBe(0);
    expect(stats.failed).toBe(1);
    expect(warns.some((w) => w.includes("移除孤儿文档失败"))).toBe(true);
  });

  it("counts only deleted=true as removed", async () => {
    const warns: string[] = [];
    const falseStats = (await setup({ deleteDocument: async () => false }, warns)).stats;
    expect(falseStats.removed).toBe(0);
    expect(falseStats.failed).toBe(0);
    const trueStats = (await setup({ deleteDocument: async () => true }, warns)).stats;
    expect(trueStats.removed).toBe(1);
    expect(trueStats.failed).toBe(0);
  });
});
