/** 快照对账移除边界单测（FR-60）：无删除能力告警跳过、删除异常计 failed、返回 false 不计 removed。 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileGuard } from "../../src/stores/file-guard";
import { rebuildIndexFromSnapshots } from "../../src/host/snapshot-store";
import type { RuntimePaths } from "../../src/host/storage-paths";
import { sha256Hex } from "../../src/core/hash";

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

  it("rebuilds legacy vault/raw + vault/sources snapshots and protects legacy orphans", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "awiki-snap-legacy-"));
    dirs.push(root);
    await fs.mkdir(path.join(root, "raw"), { recursive: true });
    await fs.mkdir(path.join(root, "sources"), { recursive: true });
    await fs.mkdir(path.join(root, "vault", "raw"), { recursive: true });
    await fs.mkdir(path.join(root, "vault", "sources"), { recursive: true });
    const docId = "b".repeat(16);
    const text = "旧布局正文\n";
    const sha256 = sha256Hex(text);
    const raw = {
      docId,
      sourceName: "legacy.md",
      sha256,
      chunks: 1,
      kbId: "general",
      sourceType: "file",
      snapshot: { path: `sources/${docId}.md`, sha256, bytes: Buffer.byteLength(text) },
    };
    await fs.writeFile(
      path.join(root, "vault", "raw", `${docId}.json`),
      JSON.stringify(raw),
      "utf8",
    );
    await fs.writeFile(path.join(root, "vault", "sources", `${docId}.md`), text, "utf8");
    const guard = new FileGuard([root]);
    const paths = {
      rawDir: path.join(root, "raw"),
      sourcesDir: path.join(root, "sources"),
      vaultDir: path.join(root, "vault"),
    } as RuntimePaths;
    const planned: unknown[] = [];
    const deleted: string[] = [];
    const stats = await rebuildIndexFromSnapshots({
      importer: {
        planSyntheticImport: async (input: unknown) => {
          planned.push(input);
          return { kind: "create" };
        },
        executeImport: async () => ({ outcome: "imported" }),
      } as never,
      index: {
        listDocuments: async () => [{ docId: "c".repeat(16), sha256: "d".repeat(64) }],
        deleteDocument: async (id: string) => {
          deleted.push(id);
          return true;
        },
      } as never,
      guard,
      paths,
    });
    expect(stats.scanned).toBe(1);
    expect(stats.restored).toBe(1);
    expect(stats.failed).toBe(0);
    expect(planned[0]).toMatchObject({ docId, text });
    expect(deleted).toEqual(["c".repeat(16)]);

    // 主布局与旧布局同 docId 时以主布局优先；只有旧 raw 的文档不得被当孤儿删除。
    const primaryId = "d".repeat(16);
    const legacyOnlyId = "e".repeat(16);
    const primaryText = "主布局正文\n";
    const primarySha = sha256Hex(primaryText);
    await fs.writeFile(
      path.join(root, "raw", `${primaryId}.json`),
      JSON.stringify({
        docId: primaryId,
        sourceName: "primary.md",
        sourceType: "file",
        snapshot: {
          path: `sources/${primaryId}.md`,
          sha256: primarySha,
          bytes: Buffer.byteLength(primaryText),
        },
      }),
      "utf8",
    );
    await fs.writeFile(path.join(root, "sources", `${primaryId}.md`), primaryText, "utf8");
    await fs.writeFile(
      path.join(root, "vault", "raw", `${legacyOnlyId}.json`),
      JSON.stringify({ docId: legacyOnlyId, sourceName: "only.json" }),
      "utf8",
    );
    const deletes2: string[] = [];
    const stats2 = await rebuildIndexFromSnapshots({
      importer: {
        planSyntheticImport: async () => ({ kind: "unchanged" }),
        executeImport: async () => ({ outcome: "unchanged" }),
      } as never,
      index: {
        listDocuments: async () => [{ docId: legacyOnlyId, sha256: "f".repeat(64) }],
        deleteDocument: async (id: string) => {
          deletes2.push(id);
          return true;
        },
      } as never,
      guard,
      paths,
    });
    expect(stats2.failed).toBe(0);
    expect(deletes2).toEqual([]);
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
