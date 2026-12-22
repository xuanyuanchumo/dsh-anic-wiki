/**
 * GitHub 私有仓库可见性探测与同步阻断测试：公开仓库拒绝、私有/未知分类、非 GitHub 跳过。
 */
import { describe, expect, it } from "vite-plus/test";
import type { GitRunResult } from "../../src/adapters/git-cli";
import { gitHubHttpsProbeUrl, probeGitHubVisibility } from "../../src/adapters/git-visibility";
import { runGitSyncOnce } from "../../src/adapters/git-sync";

function result(overrides: Partial<GitRunResult> = {}): GitRunResult {
  return {
    ok: true,
    code: 0,
    stdout: "",
    stderr: "",
    unavailable: false,
    timedOut: false,
    ...overrides,
  };
}

describe("GitHub remote visibility guard", () => {
  it("derives unauthenticated HTTPS probe URLs only for GitHub remotes", () => {
    expect(gitHubHttpsProbeUrl("https://github.com/owner/repo")).toBe(
      "https://github.com/owner/repo.git",
    );
    expect(gitHubHttpsProbeUrl("git@github.com:owner/repo.git")).toBe(
      "https://github.com/owner/repo.git",
    );
    expect(gitHubHttpsProbeUrl("file:///tmp/bare.git")).toBeUndefined();
    expect(gitHubHttpsProbeUrl("https://gitlab.com/owner/repo.git")).toBeUndefined();
  });

  it("classifies public, private, network and non-GitHub probes without credentials", async () => {
    const calls: string[][] = [];
    const publicGit = async (args: readonly string[]) => {
      calls.push([...args]);
      return result({ stdout: "" });
    };
    expect(await probeGitHubVisibility("git@github.com:owner/repo", publicGit)).toBe("public");
    expect(calls[0]).toContain("credential.helper=");
    expect(calls[0]).toContain("https://github.com/owner/repo.git");

    const privateGit = async () =>
      result({ ok: false, code: 128, stderr: "fatal: Authentication failed for repository" });
    expect(await probeGitHubVisibility("https://github.com/owner/repo.git", privateGit)).toBe(
      "non_public",
    );

    const timeoutGit = async () => result({ ok: false, code: null, timedOut: true });
    expect(await probeGitHubVisibility("https://github.com/owner/repo.git", timeoutGit)).toBe(
      "unknown",
    );

    const networkGit = async () =>
      result({
        ok: false,
        code: 128,
        stderr:
          "fatal: unable to access 'https://github.com/owner/repo.git/': Could not resolve host",
      });
    expect(await probeGitHubVisibility("https://github.com/owner/repo.git", networkGit)).toBe(
      "unknown",
    );

    let localCalled = false;
    expect(
      await probeGitHubVisibility("file:///tmp/bare.git", async () => {
        localCalled = true;
        return result();
      }),
    ).toBe("non_public");
    expect(localCalled).toBe(false);
  });

  it("blocks public GitHub remotes before origin mutation or push", async () => {
    const calls: string[][] = [];
    const git = async (args: readonly string[]) => {
      calls.push([...args]);
      return result();
    };
    const outcome = await runGitSyncOnce({
      git,
      root: "/tmp/unused",
      branch: "main",
      remote: {
        enabled: true,
        url: "https://github.com/owner/repo.git",
        syncMode: "manual",
        retry: { max: 0, backoffMs: 100 },
      },
      remoteVisibilityProbe: async () => "public",
      ensureWritable: async () => undefined,
      exists: async () => false,
    });
    expect(outcome).toEqual({
      status: "blocked",
      reason: "public_remote",
      code: "AW_STORAGE_REMOTE_PUBLIC",
    });
    expect(calls).toEqual([]);
  });
});
