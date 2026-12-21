/**
 * 存储配置与路径布局单元测试：默认值、边界校验、GitHub 地址规范化、derived 隔离与符号链接拒绝。
 */
import { describe, expect, it } from "vite-plus/test";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_STORAGE_CONFIG,
  canonicalGitHubRepoUrl,
  normalizeGitHubRepoUrl,
  normalizeStorageConfig,
} from "../../src/shared/storage-config";
import { resolvePaths, validateStorageLayout } from "../../src/host/storage-paths";

describe("storage config", () => {
  it("defaults to local + portable + manual remote disabled", () => {
    const cfg = normalizeStorageConfig(undefined, []);
    expect(cfg).toEqual(DEFAULT_STORAGE_CONFIG);
    expect(cfg.mode).toBe("local");
    expect(cfg.snapshotPolicy).toBe("portable");
    expect(cfg.git.remote.enabled).toBe(false);
    expect(cfg.git.remote.syncMode).toBe("manual");
    expect(cfg.packs).toEqual([]);
  });

  it("normalizes git config and rejects unsafe fields with degraded keys", () => {
    const degraded: string[] = [];
    const cfg = normalizeStorageConfig(
      {
        mode: "git",
        dataRoot: "data",
        derivedDir: "derived",
        snapshotPolicy: "unknown",
        git: {
          localDir: "repo",
          branch: "-evil",
          commitStrategy: "manual",
          remote: {
            enabled: true,
            url: "https://evil.example.com/u/r.git",
            syncMode: "afterCommit",
            retry: { max: 99, backoffMs: 1 },
          },
        },
        packs: [
          { id: "bad id", source: "local-dir", ref: "packs/a" },
          { id: "starter.pack", source: "git", ref: "https://github.com/o/r", version: "v1" },
          { id: "starter.pack", source: "local-dir", ref: "packs/b" },
          { id: "local.pack", source: "local-dir", ref: "../outside" },
        ],
      },
      degraded,
    );
    expect(cfg.mode).toBe("git");
    expect(cfg.snapshotPolicy).toBe("portable");
    expect(cfg.git.branch).toBe("main");
    expect(cfg.git.localDir).toBe("repo");
    expect(cfg.git.remote.enabled).toBe(false);
    expect(cfg.git.remote.url).toBe("");
    expect(cfg.git.remote.retry).toEqual({ max: 3, backoffMs: 500 });
    expect(cfg.packs).toHaveLength(1);
    expect(cfg.packs[0]).toEqual({
      id: "starter.pack",
      source: "git",
      ref: "https://github.com/o/r.git",
      version: "v1",
      enabled: true,
    });
    expect(degraded).toContain("config:storage.snapshotPolicy");
    expect(degraded).toContain("config:storage.git.branch");
    expect(degraded).toContain("config:storage.git.remote.url");
    expect(degraded).toContain("config:storage.git.remote.retry.max");
    expect(degraded).toContain("config:storage.packs");
  });

  it("normalizes only GitHub URLs and rejects credentials or other hosts", () => {
    expect(normalizeGitHubRepoUrl("https://github.com/owner/repo")).toBe(
      "https://github.com/owner/repo.git",
    );
    expect(normalizeGitHubRepoUrl("git@github.com:owner/repo.git")).toBe(
      "git@github.com:owner/repo.git",
    );
    expect(normalizeGitHubRepoUrl("https://github.com/owner/repo.git")).toBe(
      "https://github.com/owner/repo.git",
    );
    expect(normalizeGitHubRepoUrl("https://user:pat@github.com/owner/repo.git")).toBeUndefined();
    expect(normalizeGitHubRepoUrl("http://github.com/owner/repo")).toBeUndefined();
    expect(normalizeGitHubRepoUrl("https://gitlab.com/owner/repo")).toBeUndefined();
    expect(normalizeGitHubRepoUrl("file:///tmp/repo")).toBeUndefined();
    expect(normalizeGitHubRepoUrl("https://github.com/owner/repo?x=1")).toBeUndefined();
    expect(canonicalGitHubRepoUrl("https://github.com/Owner/Repo/")).toBeUndefined();
    expect(canonicalGitHubRepoUrl("https://github.com/Owner/Repo.git")).toBe(
      "https://github.com/owner/repo.git",
    );
  });
});

describe("storage path layout", () => {
  it("keeps local layout compatible and separates derived/ in git mode", () => {
    const env = { ANIC_WIKI_HOME: path.join(os.tmpdir(), "aw-home") } as NodeJS.ProcessEnv;
    const local = resolvePaths(env, process.cwd());
    expect(local.mode).toBe("local");
    expect(local.vaultDir).toBe(path.join(env.ANIC_WIKI_HOME!, "vault"));
    expect(local.evidenceDb).toBe(path.join(env.ANIC_WIKI_HOME!, "evidence", "kb.sqlite"));
    expect(validateStorageLayout(local)).toEqual([]);

    const git = resolvePaths(env, process.cwd(), {
      ...DEFAULT_STORAGE_CONFIG,
      mode: "git",
      derivedDir: path.join(env.ANIC_WIKI_HOME!, "knowledge", "derived"),
    });
    expect(validateStorageLayout(git)).toContain("storage:derived_inside_knowledge");
    const safe = resolvePaths(env, process.cwd(), {
      ...DEFAULT_STORAGE_CONFIG,
      mode: "git",
    });
    expect(safe.vaultDir).toBe(path.join(safe.knowledgeRoot, "vault"));
    expect(safe.vectorCacheDb).toBe(path.join(safe.dataRoot, "derived", "vectors.sqlite"));
    expect(validateStorageLayout(safe)).toEqual([]);
  });
});
