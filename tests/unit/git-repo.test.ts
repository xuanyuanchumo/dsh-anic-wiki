/**
 * 本地 git 知识仓库测试：初始化/协议清单、受管路径提交、schema 过新只读，以及可选远端快进/冲突中止。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { GitRepository } from "../../src/adapters/git-repo";
import { sanitizeConflictPaths } from "../../src/adapters/git-sync";
import { GITIGNORE } from "../../src/adapters/git-protocol";
import { runGit } from "../../src/adapters/git-cli";
import {
  DEFAULT_STORAGE_CONFIG,
  type AnicWikiGitRemoteConfig,
} from "../../src/shared/storage-config";
import { FileGuard } from "../../src/stores/file-guard";

const temps: string[] = [];
async function temp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-git-"));
  temps.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of temps.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

function remoteConfig(overrides: Partial<AnicWikiGitRemoteConfig> = {}): AnicWikiGitRemoteConfig {
  return {
    enabled: false,
    url: "",
    syncMode: "manual",
    retry: { max: 0, backoffMs: 100 },
    ...overrides,
  };
}

function makeRepo(
  root: string,
  remote: AnicWikiGitRemoteConfig,
  validator?: (u: string) => boolean,
) {
  const guard = new FileGuard([root]);
  return new GitRepository({
    root,
    guard,
    branch: "main",
    autoInit: true,
    snapshotPolicy: "portable",
    remote,
    now: () => new Date("2026-12-21T00:00:00.000Z"),
    ...(validator ? { remoteUrlValidator: validator } : {}),
  });
}

describe("GitRepository", () => {
  it("initializes protocol files and commits only managed paths without empty diffs", async () => {
    const dir = await temp();
    const root = path.join(dir, "knowledge");
    const repo = makeRepo(root, remoteConfig());
    await repo.init();
    const manifest = JSON.parse(await fs.readFile(path.join(root, "anic-wiki-repo.json"), "utf8"));
    expect(manifest.repoKind).toBe("anic-wiki-knowledge");
    expect(manifest.schemaVersion).toBe(1);
    expect(await fs.readFile(path.join(root, ".gitignore"), "utf8")).toBe(GITIGNORE);

    await fs.mkdir(path.join(root, "vault"), { recursive: true });
    await fs.writeFile(path.join(root, "vault", "page.md"), "# Page\n", "utf8");
    await fs.mkdir(path.join(root, "derived", "evidence"), { recursive: true });
    await fs.writeFile(path.join(root, "derived", "evidence", "kb.sqlite"), "x", "utf8");
    await fs.writeFile(path.join(root, ".npmrc"), "secret=1", "utf8");

    const first = await repo.commitManaged("first commit\nignore control");
    expect(first.committed).toBe(true);
    expect(first.hash).toMatch(/^[a-f0-9]+$/);
    const second = await repo.commitManaged("no-op");
    expect(second.committed).toBe(false);
    const files = await runGit(["ls-files", "vault"], { cwd: root });
    expect(files.ok).toBe(true);
    expect(files.stdout).toContain("vault/page.md");
    const derived = await runGit(["ls-files", "derived"], { cwd: root });
    expect(derived.stdout).toBe("");
    const npmrc = await runGit(["ls-files", ".npmrc"], { cwd: root });
    expect(npmrc.stdout).toBe("");
    const log = await runGit(["log", "-1", "--pretty=%s"], { cwd: root });
    expect(log.stdout).toBe("first commit ignore control");
  }, 90_000);

  it("rejects newer repo schema in read-only mode", async () => {
    const dir = await temp();
    const root = path.join(dir, "knowledge");
    await fs.mkdir(root, { recursive: true });
    const init = await runGit(["init", "-b", "main"], { cwd: root });
    expect(init.ok).toBe(true);
    await fs.writeFile(
      path.join(root, "anic-wiki-repo.json"),
      JSON.stringify({ schemaVersion: 99, repoKind: "anic-wiki-knowledge" }),
      "utf8",
    );
    const repo = makeRepo(root, remoteConfig());
    await expect(repo.init()).rejects.toMatchObject({ code: "AW_STORAGE_SCHEMA_TOO_NEW" });
    expect(repo.isReadOnly).toBe(true);
    await expect(repo.commitManaged("x")).rejects.toMatchObject({
      code: "AW_STORAGE_SCHEMA_TOO_NEW",
    });
  }, 90_000);

  it("rejects adopting a non-empty plain directory even when autoInit=true", async () => {
    const dir = await temp();
    const root = path.join(dir, "knowledge");
    await fs.mkdir(root, { recursive: true });
    await fs.writeFile(path.join(root, "notes.md"), "user notes\n", "utf8");
    const repo = makeRepo(root, remoteConfig());
    await expect(repo.init()).rejects.toMatchObject({
      code: "AW_STORAGE_REPO_CONFLICT",
      message: expect.stringContaining("不能自动接管非空普通目录"),
    });
    expect(await fs.readFile(path.join(root, "notes.md"), "utf8")).toBe("user notes\n");
    await expect(fs.lstat(path.join(root, ".git"))).rejects.toMatchObject({ code: "ENOENT" });
  }, 90_000);

  it("pushes, fast-forwards, and aborts on rebase conflict without force push", async () => {
    if (process.env.ANIC_WIKI_SKIP_GIT_TESTS === "1") return;
    const dir = await temp();
    const bare = path.join(dir, "remote.git");
    const initBare = await runGit(["init", "--bare", bare], { cwd: dir });
    if (!initBare.ok) return;
    await runGit(["symbolic-ref", "HEAD", "refs/heads/main"], { cwd: bare });
    const validator = (url: string) => url === bare;
    const remote = remoteConfig({ enabled: true, url: bare });
    const root = path.join(dir, "knowledge");
    const repo = makeRepo(root, remote, validator);
    await repo.init();
    await fs.mkdir(path.join(root, "vault"), { recursive: true });
    await fs.writeFile(path.join(root, "vault", "page.md"), "line-1\n", "utf8");
    expect((await repo.commitManaged("base")).committed).toBe(true);
    expect((await repo.sync()).status).toBe("pushed");

    const clone = path.join(dir, "clone");
    const cloned = await runGit(["clone", bare, clone], { cwd: dir });
    expect(cloned.ok).toBe(true);
    await runGit(["config", "user.name", "tester"], { cwd: clone });
    await runGit(["config", "user.email", "tester@localhost"], { cwd: clone });
    await fs.writeFile(path.join(clone, "vault", "remote.md"), "# From remote\n", "utf8");
    await runGit(["add", "--", "vault/remote.md"], { cwd: clone });
    await runGit(["commit", "--no-verify", "--no-gpg-sign", "-m", "remote add"], { cwd: clone });
    await runGit(["push", "origin", "main"], { cwd: clone });

    const pulled = await repo.sync();
    expect(pulled.status).toBe("pulled");
    expect(await fs.readFile(path.join(root, "vault", "remote.md"), "utf8")).toContain("remote");

    await fs.writeFile(path.join(root, "vault", "page.md"), "local-change\n", "utf8");
    await repo.commitManaged("local edit");
    await fs.writeFile(path.join(clone, "vault", "page.md"), "remote-change\n", "utf8");
    await runGit(["add", "--", "vault/page.md"], { cwd: clone });
    await runGit(["commit", "--no-verify", "--no-gpg-sign", "-m", "remote edit"], { cwd: clone });
    await runGit(["push", "origin", "main"], { cwd: clone });

    const conflict = await repo.sync();
    expect(conflict.status).toBe("conflict");
    expect(conflict.code).toBe("AW_STORAGE_SYNC_CONFLICT");
    expect(await fs.readFile(path.join(root, "vault", "page.md"), "utf8")).toBe("local-change\n");
    expect(await fs.stat(path.join(root, ".git", "rebase-merge")).catch(() => null)).toBeNull();
    expect(DEFAULT_STORAGE_CONFIG.git.remote.enabled).toBe(false);
  }, 90_000);

  it("governs multi-device conflicts: bounded paths, single-flight sync, and clean recovery", async () => {
    if (process.env.ANIC_WIKI_SKIP_GIT_TESTS === "1") return;
    expect(
      sanitizeConflictPaths(
        [
          "vault/page.md",
          "vault/page.md",
          "/etc/passwd",
          "C:\\Users\\secret.md",
          "../outside.md",
          "vault/bad\u0007.md",
          "vault/second page.md",
        ].join("\n"),
      ),
    ).toEqual(["vault/page.md", "vault/second page.md"]);
    const many = Array.from({ length: 14 }, (_, i) => `vault/p${i}.md`).join("\n");
    expect(sanitizeConflictPaths(many)).toHaveLength(10);

    const dir = await temp();
    const bare = path.join(dir, "remote.git");
    const initBare = await runGit(["init", "--bare", bare], { cwd: dir });
    if (!initBare.ok) return;
    await runGit(["symbolic-ref", "HEAD", "refs/heads/main"], { cwd: bare });
    const root = path.join(dir, "knowledge");
    const repo = makeRepo(root, remoteConfig({ enabled: true, url: bare }), (url) => url === bare);
    await repo.init();
    await fs.mkdir(path.join(root, "vault"), { recursive: true });
    await fs.writeFile(path.join(root, "vault", "page.md"), "line-1\n", "utf8");
    expect((await repo.commitManaged("base")).committed).toBe(true);
    expect((await repo.sync()).status).toBe("pushed");

    const clone = path.join(dir, "clone");
    expect((await runGit(["clone", bare, clone], { cwd: dir })).ok).toBe(true);
    await runGit(["config", "user.name", "tester"], { cwd: clone });
    await runGit(["config", "user.email", "tester@localhost"], { cwd: clone });
    await fs.writeFile(path.join(clone, "vault", "page.md"), "remote-change\n", "utf8");
    await runGit(["add", "--", "vault/page.md"], { cwd: clone });
    await runGit(["commit", "--no-verify", "--no-gpg-sign", "-m", "remote edit"], { cwd: clone });
    await runGit(["push", "origin", "main"], { cwd: clone });
    const remoteHead = (await runGit(["rev-parse", "main"], { cwd: bare })).stdout.trim();

    await fs.writeFile(path.join(root, "vault", "page.md"), "local-change\n", "utf8");
    expect((await repo.commitManaged("local edit")).committed).toBe(true);
    const localHead = (await runGit(["rev-parse", "HEAD"], { cwd: root })).stdout.trim();

    // 并发触发（启动同步/手动同步/提交后同步）合并为同一次在途执行。
    const first = repo.sync();
    const second = repo.sync();
    expect(first).toBe(second);
    const conflict = await first;
    expect(conflict.status).toBe("conflict");
    expect(conflict.reason).toBe("sync_conflict");
    expect(conflict.code).toBe("AW_STORAGE_SYNC_CONFLICT");
    expect(conflict.ahead).toBe(1);
    expect(conflict.behind).toBe(1);
    expect(conflict.conflicts).toEqual(["vault/page.md"]);
    expect(conflict.conflictCount).toBe(1);
    expect(conflict.attempts).toBe(1);
    expect(await fs.readFile(path.join(root, "vault", "page.md"), "utf8")).toBe("local-change\n");
    expect((await runGit(["rev-parse", "HEAD"], { cwd: root })).stdout.trim()).toBe(localHead);
    expect((await runGit(["rev-parse", "main"], { cwd: bare })).stdout.trim()).toBe(remoteHead);
    expect(await fs.stat(path.join(root, ".git", "rebase-merge")).catch(() => null)).toBeNull();
    expect((await repo.status()).lastSync?.conflicts).toEqual(["vault/page.md"]);

    // 人工解决冲突（本地合并远端并提交）后重试同步：推送成功且冲突明细清空。
    // 显式传入提交身份，避免依赖开发机全局 git config（CI Linux 无全局身份时 merge 会在冲突前中止）。
    const merge = await runGit(
      ["-c", "user.name=local", "-c", "user.email=local@localhost", "merge", "origin/main"],
      { cwd: root },
    );
    expect(merge.ok).toBe(false);
    expect(await fs.stat(path.join(root, ".git", "MERGE_HEAD")).catch(() => null)).not.toBeNull();
    await fs.writeFile(path.join(root, "vault", "page.md"), "resolved\n", "utf8");
    await runGit(["add", "--", "vault/page.md"], { cwd: root });
    const merged = await runGit(
      [
        "-c",
        "user.name=local",
        "-c",
        "user.email=local@localhost",
        "commit",
        "--no-verify",
        "--no-gpg-sign",
        "-m",
        "resolve conflict",
      ],
      { cwd: root },
    );
    expect(merged.ok).toBe(true);
    const recovered = await repo.sync();
    expect(recovered.status).toBe("pushed");
    expect(recovered.conflicts).toBeUndefined();
    const after = await repo.status();
    expect(after.lastSync?.status).toBe("pushed");
    expect(after.lastSync?.conflicts).toBeUndefined();
    expect(after.lastSync?.conflictCount).toBeUndefined();
    expect((await runGit(["rev-parse", "main"], { cwd: bare })).stdout.trim()).toBe(
      (await runGit(["rev-parse", "HEAD"], { cwd: root })).stdout.trim(),
    );
  }, 120_000);

  it("reconfigures remote live, clears stale lastSync, and disables sync without rewriting origin", async () => {
    if (process.env.ANIC_WIKI_SKIP_GIT_TESTS === "1") return;
    const dir = await temp();
    const bare = path.join(dir, "remote.git");
    const initBare = await runGit(["init", "--bare", bare], { cwd: dir });
    if (!initBare.ok) return;
    await runGit(["symbolic-ref", "HEAD", "refs/heads/main"], { cwd: bare });
    const root = path.join(dir, "knowledge");
    const repo = makeRepo(
      root,
      remoteConfig({ enabled: true, url: bare }),
      (url) => url === bare || url === "https://github.com/o/r2.git",
    );
    await repo.init();
    await fs.mkdir(path.join(root, "vault"), { recursive: true });
    await fs.writeFile(path.join(root, "vault", "page.md"), "line-1\n", "utf8");
    expect((await repo.commitManaged("base")).committed).toBe(true);
    expect((await repo.sync()).status).toBe("pushed");
    expect((await repo.status()).lastSync?.status).toBe("pushed");

    expect(repo.reconfigure({ remote: remoteConfig({ enabled: true, url: bare }) })).toBe(false);
    expect(
      repo.reconfigure({
        remote: remoteConfig({
          enabled: true,
          url: "https://github.com/o/r2.git",
          syncMode: "afterCommit",
        }),
      }),
    ).toBe(true);
    const status = await repo.status();
    expect(status.remoteEnabled).toBe(true);
    expect(status.syncMode).toBe("afterCommit");
    expect(status.lastSync).toBeNull();
    const origin = await runGit(["remote", "get-url", "origin"], { cwd: root });
    expect(origin.stdout.trim()).toBe(bare);

    repo.reconfigure({ remote: remoteConfig({ enabled: false, url: "" }) });
    expect((await repo.sync()).status).toBe("disabled");
    expect((await repo.status()).remoteEnabled).toBe(false);
  }, 90_000);
});
