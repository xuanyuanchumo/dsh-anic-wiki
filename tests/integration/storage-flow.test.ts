/**
 * 存储模式集成测试：starter 知识包外置导入、portable 快照重建、awiki_storage 工具与 git 受管提交。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import type { ToolDefinition } from "../../src/tools/types";
import { runGit } from "../../src/adapters/git-cli";

const tempDirs: string[] = [];
const handles: RuntimeHandle[] = [];
const STARTER = path.join(process.cwd(), "packs", "starter");

async function setup(rawConfig: Record<string, unknown>, prepare?: (dir: string) => Promise<void>) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-storage-"));
  tempDirs.push(dir);
  await fs.cp(STARTER, path.join(dir, "packs", "starter"), { recursive: true });
  if (prepare) await prepare(dir);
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
    now: () => new Date("2026-12-21T08:00:00.000Z"),
    env,
    cwd: dir,
    idSeed: "storage",
  });
  handles.push(handle);
  const exec = (name: string, args: unknown) => {
    const tool = tools.get(name);
    expect(tool, name).toBeDefined();
    return tool!.execute(args, {}, {});
  };
  return { dir, env, handle, exec };
}

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

const packConfig = (ref = "packs/starter") => [
  { id: "anic-wiki.starter", source: "local-dir", ref, enabled: true },
];

describe("storage flow", () => {
  it("imports starter pack as external knowledge, writes portable snapshots, and rebuilds from them", async () => {
    const { dir, env, handle, exec } = await setup({
      storage: { packs: packConfig() },
    });
    const status = await exec("awiki_status", {});
    expect(status.ok).toBe(true);
    const data = status.data as {
      evidence: { documents: number };
      storage?: {
        mode: string;
        snapshotPolicy: string;
        packs: Array<{ id: string; ok: boolean; imported: number }>;
      };
    };
    expect(data.evidence.documents).toBe(12);
    expect(data.storage?.mode).toBe("local");
    expect(data.storage?.snapshotPolicy).toBe("portable");
    expect(data.storage?.packs[0]).toMatchObject({ id: "anic-wiki.starter", ok: true });

    const home = path.join(dir, "home");
    const sources = await fs.readdir(path.join(home, "sources"));
    expect(sources.filter((f) => f.endsWith(".md"))).toHaveLength(12);
    const rawFiles = (await fs.readdir(path.join(home, "raw"))).filter((f) => f.endsWith(".json"));
    expect(rawFiles).toHaveLength(12);
    const raw = JSON.parse(await fs.readFile(path.join(home, "raw", rawFiles[0]!), "utf8"));
    expect(raw.sourceType).toBe("pack");
    expect(raw.snapshot?.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(raw.snapshot?.path).toMatch(/^sources\/[a-f0-9]{16}\.md$/);
    expect(await fs.readFile(path.join(home, "packs.lock.json"), "utf8")).toContain(
      "anic-wiki.starter",
    );
    expect(JSON.stringify(raw)).not.toContain(dir);

    const storageStatus = await exec("awiki_storage", { action: "status" });
    expect(storageStatus.ok).toBe(true);
    expect(storageStatus.text).toContain("local");

    // 删除派生索引后重启：应由 raw/sources 快照重建 12 篇，再幂等核对知识包
    await handle.dispose();
    await fs.rm(path.join(home, "evidence"), { recursive: true, force: true });
    const ctx2 = {
      logger: () => ({ info: () => undefined, warn: () => undefined, error: () => undefined }),
      get: () => undefined,
      on: () => () => undefined,
      effect: (fn: () => unknown) => fn(),
    };
    const second = await createRuntime(
      ctx2,
      { storage: { packs: packConfig() } },
      {
        now: () => new Date("2026-12-21T09:00:00.000Z"),
        env,
        cwd: dir,
        idSeed: "storage",
      },
    );
    handles.push(second);
    const rebuilt = await second.runtime.status();
    expect(rebuilt.evidence.documents).toBe(12);
    expect(rebuilt.storage?.packs[0]?.ok).toBe(true);
  }, 30_000);

  it("uses git mode with derived isolation and commits managed knowledge via awiki_storage", async () => {
    const { dir, handle, exec } = await setup({
      storage: {
        mode: "git",
        git: { localDir: "knowledge", branch: "main", commitStrategy: "manual" },
        packs: packConfig(),
      },
    });
    const status = await exec("awiki_status", {});
    const data = status.data as {
      evidence: { documents: number };
      storage?: { mode: string; git?: { initialized: boolean; remoteEnabled: boolean } };
    };
    expect(data.evidence.documents).toBe(12);
    expect(data.storage?.mode).toBe("git");
    expect(data.storage?.git?.initialized).toBe(true);
    expect(data.storage?.git?.remoteEnabled).toBe(false);

    const commit = await exec("awiki_storage", {
      action: "commit",
      message: "test: import starter",
    });
    expect(commit.ok).toBe(true);
    expect((commit.data as { committed: boolean }).committed).toBe(true);
    const knowledge = path.join(dir, "knowledge");
    const sources = await runGit(["ls-files", "sources"], { cwd: knowledge });
    expect(sources.stdout).toContain("sources/");
    const raw = await runGit(["ls-files", "raw"], { cwd: knowledge });
    expect(raw.stdout).toContain("raw/");
    const tracked = await runGit(["ls-files"], { cwd: knowledge });
    expect(tracked.stdout).toContain("packs.lock.json");
    expect(tracked.stdout).toContain("anic-wiki-repo.json");
    const derived = await runGit(["ls-files", "derived"], { cwd: knowledge });
    expect(derived.stdout).toBe("");
    const db = await runGit(["ls-files", "kb.sqlite"], { cwd: knowledge });
    expect(db.stdout).toBe("");
    const log = await runGit(["log", "--oneline"], { cwd: knowledge });
    expect(log.stdout).toContain("test: import starter");

    const sync = await exec("awiki_storage", { action: "sync" });
    expect(sync.ok).toBe(true);
    expect((sync.data as { status: string }).status).toBe("disabled");

    const rebuild = await exec("awiki_storage", { action: "rebuild" });
    expect(rebuild.ok).toBe(true);
    expect((rebuild.data as { scanned: number }).scanned).toBe(12);

    await handle.dispose();
    const gitFiles = await fs.readdir(path.join(knowledge, "derived")).catch(() => []);
    expect(gitFiles).toEqual([]);
  }, 30_000);

  it("keeps git mode read-only on newer repo schema and blocks all knowledge writes", async () => {
    const manifest = { schemaVersion: 99, repoKind: "anic-wiki-knowledge" };
    const { dir, handle, exec } = await setup(
      {
        storage: {
          mode: "git",
          git: { localDir: "knowledge", branch: "main", commitStrategy: "manual" },
          packs: packConfig(),
        },
      },
      async (root) => {
        const knowledge = path.join(root, "knowledge");
        await fs.mkdir(knowledge, { recursive: true });
        const init = await runGit(["init", "-b", "main"], { cwd: knowledge });
        expect(init.ok).toBe(true);
        await fs.writeFile(
          path.join(knowledge, "anic-wiki-repo.json"),
          JSON.stringify(manifest),
          "utf8",
        );
      },
    );
    const knowledge = path.join(dir, "knowledge");
    const status = await handle.runtime.storage.status();
    expect(status.mode).toBe("git");
    expect(status.git).toMatchObject({ initialized: false, readOnly: true });
    expect(status.remote?.active).toBe(false);
    expect(handle.runtime.storage.paths.mode).toBe("git");

    const toolStatus = await exec("awiki_storage", { action: "status" });
    expect(toolStatus.ok).toBe(true);
    expect(toolStatus.text).toContain("git 只读降级");

    const importPacks = await exec("awiki_storage", { action: "import-packs" });
    expect(importPacks.ok).toBe(false);
    expect(importPacks.code).toBe("AW_STORAGE_SCHEMA_TOO_NEW");
    const rebuild = await exec("awiki_storage", { action: "rebuild" });
    expect(rebuild.ok).toBe(true);
    expect((rebuild.data as { scanned: number }).scanned).toBe(0);
    const commit = await exec("awiki_storage", { action: "commit" });
    expect(commit.ok).toBe(false);
    expect(commit.code).toBe("AW_STORAGE_SCHEMA_TOO_NEW");

    await expect(
      handle.runtime.storage.guard.atomicWrite(path.join(knowledge, "vault", "x.md"), "# x\n"),
    ).rejects.toMatchObject({ code: "AW_STORAGE_SCHEMA_TOO_NEW" });
    await expect(
      handle.runtime.storage.guard.remove(path.join(knowledge, "anic-wiki-repo.json")),
    ).rejects.toMatchObject({ code: "AW_STORAGE_SCHEMA_TOO_NEW" });
    expect(
      JSON.parse(await fs.readFile(path.join(knowledge, "anic-wiki-repo.json"), "utf8")),
    ).toEqual(manifest);
    // 派生层不在知识根内，只读降级期间仍可维护。
    await handle.runtime.storage.guard.atomicWrite(
      path.join(dir, "home", "derived", "probe.txt"),
      "ok",
    );
    expect(await fs.readFile(path.join(dir, "home", "derived", "probe.txt"), "utf8")).toBe("ok");
  }, 30_000);

  it("does not resurrect disabled pack documents during snapshot rebuild", async () => {
    const { handle, exec } = await setup({ storage: { packs: packConfig() } });
    const docCount = async (): Promise<number> => {
      const status = await exec("awiki_status", {});
      return (status.data as { evidence: { documents: number } }).evidence.documents;
    };
    expect(await docCount()).toBe(12);
    await handle.runtime.storage.managePack("disable", "anic-wiki.starter");
    expect(await docCount()).toBe(0);
    const rebuilt = await handle.runtime.storage.rebuild();
    expect(rebuilt.scanned).toBe(12);
    expect(rebuilt.restored).toBe(0);
    expect(rebuilt.removed).toBe(0);
    expect(await docCount()).toBe(0);
    await handle.runtime.storage.managePack("enable", "anic-wiki.starter");
    expect(await docCount()).toBe(12);
  }, 30_000);
});
