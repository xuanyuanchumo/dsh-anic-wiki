/**
 * git 只读体检探测测试：干净基线、脏工作区、本地领先与分叉候选。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runGit } from "../../src/adapters/git-cli";
import { probeGitWorktree } from "../../src/adapters/git-health";

const temps: string[] = [];
afterEach(async () => {
  for (const dir of temps.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

async function git(args: string[], cwd: string): Promise<string> {
  const res = await runGit(args, { cwd, timeoutMs: 10_000 });
  expect(res.ok, `${args.join(" ")}: ${res.stderr}`).toBe(true);
  return res.stdout.trim();
}

describe("probeGitWorktree", () => {
  it("reports clean, dirty, ahead and diverged states without writing the repo", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-git-health-"));
    temps.push(root);
    await git(["init", "-b", "main"], root);
    await git(["config", "user.name", "tester"], root);
    await git(["config", "user.email", "tester@example.com"], root);
    await fs.writeFile(path.join(root, "a.txt"), "one\n", "utf8");
    await git(["add", "--", "a.txt"], root);
    await git(["commit", "-m", "first"], root);
    await git(["update-ref", "refs/remotes/origin/main", "HEAD"], root);

    const clean = await probeGitWorktree({ root, branch: "main", remoteEnabled: true });
    expect(clean).toMatchObject({ dirty: false, ahead: 0, behind: 0, diverged: false });
    expect(clean.detail).toContain("一致");

    await fs.writeFile(path.join(root, "a.txt"), "two\n", "utf8");
    const dirty = await probeGitWorktree({ root, branch: "main", remoteEnabled: true });
    expect(dirty.dirty).toBe(true);
    expect(dirty.detail).toContain("未提交改动");
    await git(["add", "--", "a.txt"], root);
    await git(["commit", "-m", "second"], root);
    const ahead = await probeGitWorktree({ root, branch: "main", remoteEnabled: true });
    expect(ahead).toMatchObject({ dirty: false, ahead: 1, behind: 0, diverged: false });
    expect(ahead.detail).toContain("本地领先 1");

    await git(["checkout", "-b", "side", "HEAD~1"], root);
    await fs.writeFile(path.join(root, "b.txt"), "side\n", "utf8");
    await git(["add", "--", "b.txt"], root);
    await git(["commit", "-m", "side"], root);
    const side = await git(["rev-parse", "HEAD"], root);
    await git(["checkout", "main"], root);
    await git(["update-ref", "refs/remotes/origin/main", side], root);
    const diverged = await probeGitWorktree({ root, branch: "main", remoteEnabled: true });
    expect(diverged).toMatchObject({ ahead: 1, behind: 1, diverged: true });
    expect(diverged.detail).toContain("分叉");

    const noRemote = await probeGitWorktree({ root, branch: "main", remoteEnabled: false });
    expect(noRemote.diverged).toBe(false);
    expect(noRemote.detail).toContain("未启用远端同步");

    await git(["update-ref", "-d", "refs/remotes/origin/main"], root);
    const noTracking = await probeGitWorktree({ root, branch: "main", remoteEnabled: true });
    expect(noTracking).toMatchObject({ ahead: 0, behind: 0, diverged: false });
    expect(noTracking.detail).toContain("未建立远端跟踪分支");
  }, 30_000);
});
