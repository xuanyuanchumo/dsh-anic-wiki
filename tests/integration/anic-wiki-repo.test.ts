/**
 * anic-wiki 测试知识仓库集成：fixture 启动重建、页面与检索、删除对账、远端拉取后索引刷新（FR-60）。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRuntime, type RuntimeHandle } from "../../src/host/runtime";
import { runGit } from "../../src/adapters/git-cli";
import type { ToolDefinition } from "../../src/tools/types";
import { PLUGIN_VERSION } from "../../src/version";

const FIXTURE = path.join(process.cwd(), "fixtures", "anic-wiki-repo");
const tempDirs: string[] = [];
const handles: RuntimeHandle[] = [];

async function tempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function git(args: string[], cwd: string): Promise<void> {
  const res = await runGit(args, { cwd });
  if (!res.ok) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
}

async function initGitRepo(root: string): Promise<void> {
  await git(["init", "-b", "main"], root);
  await git(["config", "user.name", "tester"], root);
  await git(["config", "user.email", "tester@localhost"], root);
  await git(["add", "-A"], root);
  await git(["commit", "--no-verify", "--no-gpg-sign", "-m", "seed anic-wiki fixture"], root);
}

async function boot(dir: string, repoDir: string) {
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
  const handle = await createRuntime(
    ctx,
    {
      storage: {
        mode: "git",
        dataRoot: path.join(dir, "data"),
        git: {
          localDir: repoDir,
          branch: "main",
          autoInit: true,
          commitStrategy: "manual",
        },
        packs: [],
      },
    },
    {
      now: () => new Date("2026-12-22T08:00:00.000Z"),
      env: {
        ...process.env,
        ANIC_WIKI_HOME: path.join(dir, "home"),
        DSH_HOME: path.join(dir, "dsh"),
      },
      cwd: dir,
      idSeed: "anic-wiki-repo",
    },
  );
  handles.push(handle);
  const exec = (name: string, args: unknown) => {
    const tool = tools.get(name);
    if (!tool) throw new Error(`missing tool ${name}`);
    return tool.execute(args, {}, {});
  };
  return { exec };
}

type StatusData = {
  version: string;
  evidence: { documents: number };
  compilation: { pages: number };
  storage?: { mode: string; git?: { lastSync?: { status: string } } };
};

afterEach(async () => {
  for (const handle of handles.splice(0)) await handle.dispose().catch(() => undefined);
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

describe("anic-wiki repository fixture", () => {
  it("loads fixture repo in git mode, rebuilds 6 documents and renders pages, then removes deleted doc on rebuild", async () => {
    const dir = await tempDir("anic-wiki-repo-");
    const repoDir = path.join(dir, "repo");
    await fs.cp(FIXTURE, repoDir, { recursive: true });
    await initGitRepo(repoDir);

    const manifest = JSON.parse(
      await fs.readFile(path.join(repoDir, "anic-wiki-repo.json"), "utf8"),
    ) as { createdBy: string };
    expect(manifest.createdBy).toBe(`dsh-anic-wiki@${PLUGIN_VERSION}`);

    const { exec } = await boot(dir, repoDir);
    const status = await exec("awiki_status", {});
    expect(status.ok).toBe(true);
    const data = status.data as StatusData;
    expect(data.version).toBe(PLUGIN_VERSION);
    expect(data.evidence.documents).toBe(6);
    expect(data.compilation.pages).toBe(5);
    expect(data.storage?.mode).toBe("git");

    const search = await exec("awiki_search", { query: "可移植快照 哈希", limit: 5 });
    expect(search.ok).toBe(true);
    expect(JSON.stringify(search.data)).toContain("590697abd2dcfa8d");

    // 仓库移除一篇文档（raw + sources），rebuild 仅将其移出索引并计入 removed
    const rawFiles = (await fs.readdir(path.join(repoDir, "raw"))).filter((f) =>
      f.endsWith(".json"),
    );
    const victimRaw = rawFiles[0]!;
    const victimDocId = victimRaw.slice(0, -5);
    await fs.rm(path.join(repoDir, "raw", victimRaw));
    await fs.rm(path.join(repoDir, "sources", `${victimDocId}.md`));
    const rebuild = await exec("awiki_storage", { action: "rebuild" });
    expect(rebuild.ok).toBe(true);
    expect(rebuild.text).toContain("移除 1");
    const after = await exec("awiki_status", {});
    expect((after.data as StatusData).evidence.documents).toBe(5);
  }, 30_000);

  it("keeps fixture repo free of runtime state and protocol manifest readable", async () => {
    const manifest = JSON.parse(
      await fs.readFile(path.join(FIXTURE, "anic-wiki-repo.json"), "utf8"),
    ) as Record<string, unknown>;
    expect(manifest).toMatchObject({
      schemaVersion: 1,
      repoKind: "anic-wiki-knowledge",
      snapshotPolicy: "portable",
      packsLock: "packs.lock.json",
    });
    expect(manifest.createdBy).toBe(`dsh-anic-wiki@${PLUGIN_VERSION}`);
    const top = await fs.readdir(FIXTURE);
    expect(top).not.toContain(".git");
    expect(top).not.toContain("evidence");
    expect(top).not.toContain("cache");
  });
});
