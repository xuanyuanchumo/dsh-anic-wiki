/**
 * P5 存储闭环集成测试：备份归档、迁移预览/确认/清理、存储体检（快照缺失/失效、包漂移）。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import type { ToolDefinition } from "../../src/tools/types";
import { sha256Hex } from "../../src/core/hash";

const tempDirs: string[] = [];
const handles: RuntimeHandle[] = [];
const STARTER = path.join(process.cwd(), "packs", "starter");

async function setup(rawConfig: Record<string, unknown>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-p5-"));
  tempDirs.push(dir);
  await fs.cp(STARTER, path.join(dir, "packs", "starter"), { recursive: true });
  const tools = new Map<string, ToolDefinition>();
  const services: Record<string, unknown> = {
    tools: {
      register: (tool: ToolDefinition) => {
        tools.set(tool.name, tool);
        return () => tools.delete(tool.name);
      },
    },
  };
  const ctx = {
    logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }),
    get: (name: string) => services[name],
    on: () => () => undefined,
    effect: (fn: () => unknown) => fn(),
  };
  const env = {
    ...process.env,
    ANIC_WIKI_HOME: path.join(dir, "home"),
    DSH_HOME: path.join(dir, "dsh"),
  };
  const handle = await createRuntime(ctx, rawConfig, {
    now: () => new Date("2026-12-22T08:00:00.000Z"),
    env,
    cwd: dir,
    idSeed: "p5",
  });
  handles.push(handle);
  const exec = (name: string, args: unknown) => {
    const tool = tools.get(name);
    expect(tool, name).toBeDefined();
    return tool!.execute(args, {}, {});
  };
  return { dir, env, handle, exec };
}

function tarGzNames(gz: Buffer): string[] {
  const tar = zlib.gunzipSync(gz);
  const names: string[] = [];
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const read = (start: number, len: number) =>
      header
        .subarray(start, start + len)
        .toString("utf8")
        .replace(/\0/g, "")
        .trim();
    const name = read(0, 100);
    const prefix = read(345, 155);
    const size = parseInt(read(124, 12).replace(/\0/g, "") || "0", 8);
    names.push(prefix ? `${prefix}/${name}` : name);
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return names;
}

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

const PACKS = [
  { id: "anic-wiki.starter", source: "local-dir", ref: "packs/starter", enabled: true },
];

describe("storage backup and migrate (P5)", () => {
  it("exports deterministic backup archive without derived data or absolute paths", async () => {
    const { dir, exec } = await setup({ storage: { packs: PACKS } });
    const first = await exec("awiki_storage", { action: "backup" });
    expect(first.ok).toBe(true);
    const data = first.data as {
      file: string;
      bytes: number;
      sha256: string;
      fileCount: number;
      counts: { raw: number; snapshots: number; other: number };
    };
    expect(data.file).toMatch(/^backups\/anic-wiki-backup-20261222T080000Z\.tar\.gz$/);
    expect(data.fileCount).toBe(25);
    expect(data.counts).toEqual({ pages: 0, snapshots: 12, raw: 12, other: 1 });
    const archivePath = path.join(dir, "home", data.file);
    const bytes = await fs.readFile(archivePath);
    expect(bytes.byteLength).toBe(data.bytes);
    expect(sha256Hex(bytes)).toBe(data.sha256);
    const names = tarGzNames(bytes);
    expect(names).toContain("manifest.json");
    expect(names.filter((name) => name.startsWith("files/sources/"))).toHaveLength(12);
    expect(names.filter((name) => name.startsWith("files/raw/"))).toHaveLength(12);
    expect(names).toContain("files/packs.lock.json");
    expect(names.some((name) => name.includes("evidence") || name.includes("derived"))).toBe(false);
    const tarText = zlib.gunzipSync(bytes).toString("utf8");
    expect(tarText).not.toContain(dir);
    expect(tarText).toContain('"kind":"anic-wiki-backup"');

    const second = await exec("awiki_storage", { action: "backup" });
    expect(second.ok).toBe(true);
    expect((second.data as { file: string }).file).toMatch(/-2\.tar\.gz$/);
    expect((second.data as { sha256: string }).sha256).toBe(data.sha256);
  }, 30_000);

  it("requires preview token before migration, copies assets, and preserves old root", async () => {
    const { dir, exec } = await setup({ storage: { packs: PACKS } });
    const targetRoot = path.join(dir, "migrated-local");
    const preview = await exec("awiki_storage", { action: "migrate", targetRoot });
    expect(preview.ok).toBe(true);
    const plan = preview.data as {
      preview: boolean;
      fileCount: number;
      planToken: string;
      targetRoot: string;
      counts: { raw: number; snapshots: number; other: number };
      warnings: string[];
    };
    expect(plan.preview).toBe(true);
    expect(plan.fileCount).toBe(25);
    expect(plan.planToken).toMatch(/^[a-f0-9]{32}$/);
    expect(plan.warnings.join("")).toContain("旧知识根");
    await expect(fs.lstat(targetRoot)).rejects.toMatchObject({ code: "ENOENT" });

    const missingToken = await exec("awiki_storage", {
      action: "migrate",
      targetRoot,
      confirm: true,
    });
    expect(missingToken.ok).toBe(false);
    expect(missingToken.code).toBe("AW_STORAGE_REPO_CONFLICT");

    const staleToken = await exec("awiki_storage", {
      action: "migrate",
      targetRoot,
      confirm: true,
      planToken: "00000000000000000000000000000000",
    });
    expect(staleToken.ok).toBe(false);
    expect(staleToken.code).toBe("AW_STORAGE_REPO_CONFLICT");

    const done = await exec("awiki_storage", {
      action: "migrate",
      targetRoot,
      confirm: true,
      planToken: plan.planToken,
    });
    expect(done.ok).toBe(true);
    const result = done.data as {
      migrated: boolean;
      verified: number;
      files: number;
      oldRootRetained: boolean;
      targetKnowledgeRoot: string;
    };
    expect(result).toMatchObject({
      migrated: true,
      verified: 25,
      files: 25,
      oldRootRetained: true,
    });
    expect(await fs.readdir(path.join(targetRoot, "sources"))).toHaveLength(12);
    expect(await fs.readdir(path.join(targetRoot, "raw"))).toHaveLength(12);
    expect(await fs.readdir(path.join(targetRoot, "sources"))).not.toContain("derived");
    await expect(fs.lstat(path.join(targetRoot, "evidence"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(await fs.readdir(path.join(dir, "home", "sources"))).toHaveLength(12);
    expect(await fs.readdir(path.join(dir, "home", "raw"))).toHaveLength(12);

    const again = await exec("awiki_storage", { action: "migrate", targetRoot });
    expect(again.ok).toBe(false);
    expect(again.code).toBe("AW_STORAGE_REPO_CONFLICT");
  }, 30_000);

  it("migrates to git mode target knowledge root and rejects unauthorized/overlapping targets", async () => {
    const { dir, exec } = await setup({ storage: { packs: PACKS } });
    const targetRoot = path.join(dir, "migrated-git");
    const preview = await exec("awiki_storage", {
      action: "migrate",
      targetRoot,
      targetMode: "git",
    });
    expect(preview.ok).toBe(true);
    const plan = preview.data as { planToken: string; targetKnowledgeRoot: string };
    expect(plan.targetKnowledgeRoot).toBe(path.join(targetRoot, "knowledge"));
    const done = await exec("awiki_storage", {
      action: "migrate",
      targetRoot,
      targetMode: "git",
      confirm: true,
      planToken: plan.planToken,
    });
    expect(done.ok).toBe(true);
    expect(await fs.readdir(path.join(targetRoot, "knowledge", "sources"))).toHaveLength(12);
    expect(
      JSON.parse(await fs.readFile(path.join(targetRoot, "knowledge", "packs.lock.json"), "utf8"))
        .packs[0].id,
    ).toBe("anic-wiki.starter");

    const denied = await exec("awiki_storage", {
      action: "migrate",
      targetRoot: path.join(path.parse(dir).root, `anic-wiki-outside-${process.pid}-${Date.now()}`),
    });
    expect(denied.ok).toBe(false);
    expect(denied.code).toBe("AW_PATH_DENIED");

    const overlap = await exec("awiki_storage", {
      action: "migrate",
      targetRoot: path.join(dir, "home"),
    });
    expect(overlap.ok).toBe(false);
    expect(overlap.code).toBe("AW_STORAGE_REPO_CONFLICT");
  }, 30_000);

  it("reports snapshot missing/stale and pack drift read-only through storage health", async () => {
    const { dir, handle } = await setup({ storage: { packs: PACKS } });
    const home = path.join(dir, "home");
    const initial = await handle.runtime.storage.health();
    expect(initial.summary).toMatchObject({
      snapshotMissing: 0,
      snapshotStale: 0,
      packDrift: 0,
      packFailed: 0,
      repoDiverged: false,
    });
    expect(initial.repo).toBeNull();

    const rawFiles = (await fs.readdir(path.join(home, "raw"))).filter((f) => f.endsWith(".json"));
    const sources = (await fs.readdir(path.join(home, "sources"))).filter((f) => f.endsWith(".md"));
    await fs.rm(path.join(home, "sources", sources[0]!));
    await fs.appendFile(path.join(home, "sources", sources[1]!), "\n被篡改\n", "utf8");

    const lockPath = path.join(home, "packs.lock.json");
    const lock = JSON.parse(await fs.readFile(lockPath, "utf8"));
    lock.packs[0].version = "9.9.9";
    await fs.writeFile(lockPath, JSON.stringify(lock), "utf8");

    const health = await handle.runtime.storage.health();
    expect(health.summary.snapshotMissing).toBe(1);
    expect(health.summary.snapshotStale).toBe(1);
    expect(health.summary.packDrift).toBe(1);
    expect(health.snapshotIssues.map((item) => item.kind).sort()).toEqual(["missing", "stale"]);
    expect(health.packDrift[0]).toMatchObject({
      packId: "anic-wiki.starter",
      kind: "version_changed",
    });
    expect(rawFiles).toHaveLength(12);
    expect(JSON.stringify(health)).not.toContain(home);

    await fs.writeFile(lockPath, "{broken", "utf8");
    const invalidLock = await handle.runtime.storage.health();
    expect(invalidLock.packDrift[0]).toMatchObject({ packId: "packs.lock", kind: "lock_invalid" });
  }, 30_000);

  it("scans v0.3 vault/raw legacy snapshots and flags corrupt or mismatched pointers", async () => {
    const { dir, handle } = await setup({ storage: { packs: PACKS } });
    const home = path.join(dir, "home");
    const legacyRaw = path.join(home, "vault", "raw");
    const legacySources = path.join(home, "vault", "sources");
    await fs.mkdir(legacyRaw, { recursive: true });
    await fs.mkdir(legacySources, { recursive: true });
    const rawFiles = (await fs.readdir(path.join(home, "raw"))).filter((f) => f.endsWith(".json"));
    const sources = (await fs.readdir(path.join(home, "sources"))).filter((f) => f.endsWith(".md"));
    for (const file of rawFiles) {
      await fs.rename(path.join(home, "raw", file), path.join(legacyRaw, file));
    }
    for (const file of sources) {
      await fs.rename(path.join(home, "sources", file), path.join(legacySources, file));
    }
    await fs.rm(path.join(home, "raw"), { recursive: true, force: true });
    await fs.rm(path.join(home, "sources"), { recursive: true, force: true });
    // 主 raw 路径不可读（是普通文件）时仍应尽力扫描旧布局。
    await fs.writeFile(path.join(home, "raw"), "not-a-directory", "utf8");

    const clean = await handle.runtime.storage.health();
    expect(clean.summary.snapshotMissing).toBe(0);
    expect(clean.summary.snapshotStale).toBe(0);
    expect(rawFiles).toHaveLength(12);

    const corruptFile = rawFiles[0]!;
    await fs.writeFile(path.join(legacyRaw, corruptFile), "{broken", "utf8");
    const mismatchFile = rawFiles[1]!;
    const mismatch = JSON.parse(await fs.readFile(path.join(legacyRaw, mismatchFile), "utf8"));
    mismatch.docId = "f".repeat(16);
    await fs.writeFile(path.join(legacyRaw, mismatchFile), JSON.stringify(mismatch), "utf8");

    const health = await handle.runtime.storage.health();
    expect(health.summary.snapshotMissing).toBe(0);
    expect(health.summary.snapshotStale).toBe(2);
    expect(health.snapshotIssues).toHaveLength(2);
    expect(
      health.snapshotIssues
        .filter((item) => item.kind === "stale")
        .map((item) => item.docId)
        .sort(),
    ).toEqual([corruptFile.slice(0, -5), mismatchFile.slice(0, -5)].sort());
    expect(health.snapshotIssues.some((item) => item.detail.includes("无法读取或解析"))).toBe(true);
    expect(health.snapshotIssues.some((item) => item.detail.includes("docId 与文件名不一致"))).toBe(
      true,
    );
  }, 30_000);

  it("reports git worktree dirty state in health for git storage mode", async () => {
    const { handle } = await setup({
      storage: {
        mode: "git",
        git: { localDir: "knowledge", branch: "main", commitStrategy: "manual" },
        packs: PACKS,
      },
    });
    const health = await handle.runtime.storage.health();
    expect(health.mode).toBe("git");
    expect(health.repo).toMatchObject({
      initialized: true,
      remoteEnabled: false,
      dirty: true,
      diverged: false,
      ahead: 0,
      behind: 0,
    });
    expect(health.repo?.detail).toContain("未启用远端同步");
  }, 30_000);
});
