/**
 * 证据快照策略测试：portable / pages_only、workspace_scan 豁免与原始指针脱敏。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildRawPointer, shouldWriteSnapshot, writeSnapshot } from "../../src/host/snapshot-store";
import { resolvePaths } from "../../src/host/storage-paths";
import { FileGuard } from "../../src/stores/file-guard";

const temps: string[] = [];
async function temp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-snap-"));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of temps.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

describe("snapshot policy", () => {
  it("writes normalized portable snapshots and skips workspace_scan / pages_only", async () => {
    expect(shouldWriteSnapshot("file", "portable")).toBe(true);
    expect(shouldWriteSnapshot("pack", "portable")).toBe(true);
    expect(shouldWriteSnapshot("workspace_scan", "portable")).toBe(false);
    expect(shouldWriteSnapshot("file", "pages_only")).toBe(false);

    const dir = await temp();
    const paths = resolvePaths(
      { ANIC_WIKI_HOME: path.join(dir, "home") } as NodeJS.ProcessEnv,
      dir,
    );
    const guard = new FileGuard([paths.dataRoot]);
    await guard.ensureDir(paths.sourcesDir);
    const docId = "0123456789abcdef";
    const portable = await writeSnapshot({
      docId,
      text: "a\r\nb",
      sourceType: "file",
      policy: "portable",
      guard,
      sourcesDir: paths.sourcesDir,
    });
    expect(portable.snapshot).toMatchObject({ path: `sources/${docId}.md`, bytes: 3 });
    expect(await fs.readFile(path.join(paths.sourcesDir, `${docId}.md`), "utf8")).toBe("a\nb");

    const skipped = await writeSnapshot({
      docId,
      text: "a",
      sourceType: "workspace_scan",
      policy: "portable",
      guard,
      sourcesDir: paths.sourcesDir,
    });
    expect(skipped.snapshot).toBe(false);

    const pagesOnly = await writeSnapshot({
      docId: "fedcba9876543210",
      text: "x",
      sourceType: "file",
      policy: "pages_only",
      guard,
      sourcesDir: paths.sourcesDir,
    });
    expect(pagesOnly.snapshot).toBe(false);
    expect(await fs.readdir(paths.sourcesDir)).toEqual([`${docId}.md`]);

    const invalid = await writeSnapshot({
      docId: "bad",
      text: "x",
      sourceType: "file",
      policy: "portable",
      guard,
      sourcesDir: paths.sourcesDir,
    });
    expect(invalid.snapshot).toBe(false);
    expect(invalid.warning).toBe("invalid_doc_id");
  });

  it("builds raw pointers without absolute paths", () => {
    const pointer = buildRawPointer(
      {
        docId: "0123456789abcdef",
        sourceName: "note.md",
        sha256: "a".repeat(64),
        chunks: 2,
        kbId: "general",
        sourceType: "pack",
        outcome: "imported",
        indexed: true,
        degraded: false,
        sourceMeta: { packId: "anic-wiki.starter", packVersion: "1.0.0" },
      },
      { path: "sources/0123456789abcdef.md", sha256: "a".repeat(64), bytes: 10 },
      "2026-12-21T00:00:00.000Z",
    );
    expect(pointer.snapshot).toEqual({
      path: "sources/0123456789abcdef.md",
      sha256: "a".repeat(64),
      bytes: 10,
    });
    expect(JSON.stringify(pointer)).not.toContain(":\\");
  });
});
