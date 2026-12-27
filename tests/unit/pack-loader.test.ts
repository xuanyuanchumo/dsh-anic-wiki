/**
 * 知识包加载器授权根边界测试：git 物化目录不得反向扩大 FileGuard 可读根（PATH-1 同类）。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PACK_SCHEMA_VERSION } from "../../src/contracts/constants";
import { sha256Hex, utf8ByteLength } from "../../src/core/hash";
import { importKnowledgePacks } from "../../src/host/pack-loader";
import { FileGuard } from "../../src/stores/file-guard";
import type { ImportService } from "../../src/engines/import-service";
import type { AnicWikiPackConfig } from "../../src/shared/storage-config";

const tempDirs: string[] = [];

async function makeTemp(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

async function writePack(dir: string, id: string): Promise<void> {
  const text = "# Pack Doc\n\nBody\n";
  const entry = {
    path: "docs/a.md",
    title: "A",
    category: "guide",
    sourceUrl: "https://example.com/a",
    siteDomain: "example.com",
    capturedAt: "2026-12-23T00:00:00.000Z",
    sha256: sha256Hex(text),
    bytes: utf8ByteLength(text),
    kbId: "general",
  };
  const manifest = {
    schemaVersion: PACK_SCHEMA_VERSION,
    id,
    version: "1.0.0",
    title: "Test Pack",
    updated: "2026-12-23",
    entries: [entry],
    sources: [entry.sourceUrl],
  };
  await fs.mkdir(path.join(dir, "docs"), { recursive: true });
  await fs.writeFile(path.join(dir, "pack.json"), JSON.stringify(manifest), "utf8");
  await fs.writeFile(path.join(dir, entry.path), text, "utf8");
}

function importerStub(): Pick<ImportService, "planSyntheticImport" | "executeImport"> {
  return {
    planSyntheticImport: (async () => ({ kind: "unchanged" })) as never,
    executeImport: (async () => ({ outcome: "unchanged" })) as never,
  };
}

const packConfig = (ref = "packs/test"): AnicWikiPackConfig[] => [
  { id: "test.pack", source: "git", ref, enabled: true },
];

describe("pack-loader git materialization boundary", () => {
  it("refuses materialized dirs outside authorized roots and does not widen the guard", async () => {
    const dataRoot = await makeTemp("anic-pack-data-");
    const outside = await makeTemp("anic-pack-outside-");
    await writePack(outside, "test.pack");
    const guard = new FileGuard([dataRoot]);
    const rootsBefore = [...guard.roots];
    const warnings: string[] = [];
    const summary = await importKnowledgePacks(packConfig(), {
      importer: importerStub(),
      guard,
      cwd: dataRoot,
      packsLockFile: path.join(dataRoot, "packs.lock.json"),
      now: () => new Date("2026-12-23T00:00:00.000Z"),
      warn: (msg) => warnings.push(msg),
      materializeGitPack: async () => outside,
    });
    expect(summary.failed).toBe(1);
    expect(summary.packs[0]).toMatchObject({
      id: "test.pack",
      ok: false,
      failed: 1,
      reason: "AW_PACK_SOURCE_DENIED",
    });
    expect(guard.roots).toEqual(rootsBefore);
    expect(guard.roots).not.toContain(await fs.realpath(outside));
    expect(warnings.some((w) => w.includes("test.pack"))).toBe(true);
  });

  it("loads git packs whose materialized dir stays inside an authorized root", async () => {
    const dataRoot = await makeTemp("anic-pack-data-");
    const inside = path.join(dataRoot, "packs-cache", "test.pack");
    await writePack(inside, "test.pack");
    const guard = new FileGuard([dataRoot]);
    const rootsBefore = [...guard.roots];
    const summary = await importKnowledgePacks(packConfig(), {
      importer: importerStub(),
      guard,
      cwd: dataRoot,
      packsLockFile: path.join(dataRoot, "packs.lock.json"),
      now: () => new Date("2026-12-23T00:00:00.000Z"),
      materializeGitPack: async () => inside,
    });
    expect(summary.failed).toBe(0);
    expect(summary.unchanged).toBe(1);
    expect(summary.packs[0]).toMatchObject({ id: "test.pack", ok: true, unchanged: 1 });
    expect(guard.roots).toEqual(rootsBefore);
  });

  it("rejects local-dir pack entries whose real path escapes the pack directory", async () => {
    const dataRoot = await makeTemp("anic-pack-data-");
    const packDir = path.join(dataRoot, "packs", "test");
    await writePack(packDir, "test.pack");
    const decoyPath = path.join(dataRoot, "secret.md");
    const decoyText = "# Pack Doc\n\nBody\n";
    await fs.writeFile(decoyPath, decoyText, "utf8");
    const guard = new FileGuard([dataRoot]);
    const original = guard.resolveReadable.bind(guard);
    guard.resolveReadable = async (input, options) => {
      if (String(input).endsWith(`${path.sep}docs${path.sep}a.md`)) {
        return { realPath: await fs.realpath(decoyPath), size: Buffer.byteLength(decoyText) };
      }
      return original(input, options);
    };
    const summary = await importKnowledgePacks(
      [{ id: "test.pack", source: "local-dir", ref: packDir, enabled: true }],
      {
        importer: importerStub(),
        guard,
        cwd: dataRoot,
        packsLockFile: path.join(dataRoot, "packs.lock.json"),
        now: () => new Date("2026-12-23T00:00:00.000Z"),
      },
    );
    expect(summary.failed).toBe(1);
    expect(summary.packs[0]).toMatchObject({
      id: "test.pack",
      ok: false,
      failed: 1,
      reason: "AW_PACK_INVALID",
    });
  });
});
