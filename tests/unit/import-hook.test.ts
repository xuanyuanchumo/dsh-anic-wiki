/**
 * 导入完成钩子单测：raw 指针写入失败时保留不阻断语义，但必须标记 degraded 并记录 warn。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileGuard } from "../../src/stores/file-guard";
import { createSnapshotImportHook } from "../../src/host/import-hook";
import type { ImportResult } from "../../src/engines/import-types";
import type { RuntimePaths } from "../../src/host/storage-paths";
import { sha256Hex } from "../../src/core/hash";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("snapshot import hook", () => {
  it("marks degraded and warns when raw pointer write fails without breaking import", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "awiki-hook-"));
    dirs.push(root);
    const sourcesDir = path.join(root, "sources");
    const rawDir = path.join(root, "raw");
    const guard = new FileGuard([root]);
    await fs.mkdir(sourcesDir, { recursive: true });
    const text = "# 导入正文\n";
    const docId = "a".repeat(16);
    const info: ImportResult = {
      docId,
      sourceName: "a.md",
      chunks: 1,
      indexed: true,
      sha256: sha256Hex(text),
      outcome: "imported",
      degraded: false,
      kbId: "general",
      sourceType: "file",
      sourceMeta: {},
    };
    const paths = { sourcesDir, rawDir, snapshotPolicy: "portable" } as RuntimePaths;
    const degraded: string[] = [];
    const warns: string[] = [];
    const hook = createSnapshotImportHook({
      guard,
      paths,
      wiki: {
        writeRawPointer: async () => {
          throw new Error("disk full");
        },
      },
      degraded,
      logger: { warn: (message: string) => warns.push(message) } as never,
      now: () => new Date("2026-12-24T00:00:00.000Z"),
    });
    await hook(info, "", { text });
    expect(degraded).toEqual(["snapshot"]);
    expect(warns.some((w) => w.includes("原始指针写入失败"))).toBe(true);
    expect(await fs.readFile(path.join(sourcesDir, `${docId}.md`), "utf8")).toBe(text);
    expect(await fs.readdir(rawDir).catch(() => [])).toEqual([]);
  });
});
