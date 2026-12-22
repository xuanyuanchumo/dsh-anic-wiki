/**
 * 设置页存储/Git 子 patch 校验与安全投影单测（FR-51、SEC-02/03）。
 */
import { describe, expect, it } from "vite-plus/test";
import { normalizeConfig } from "../../src/config-normalize";
import { buildKnowledgeBaseDescriptors } from "../../src/shared/knowledge-bases";
import { buildSettingsConfigDto, validateSettingsPatch } from "../../src/shared/settings";
import {
  isValidStorageRetryBackoffMs,
  isValidStorageRetryMax,
  normalizeStorageBranch,
} from "../../src/shared/storage-config";

const baseCfg = normalizeConfig({}).cfg;
const baseDescriptors = buildKnowledgeBaseDescriptors(baseCfg.knowledgeBases.custom);
const ctx = {
  descriptors: baseDescriptors,
  defaultWrite: "general",
  recallScope: [],
  storage: baseCfg.storage,
};

describe("settings storage projection", () => {
  it("projects safe storage fields without filesystem paths or secrets", () => {
    const cfg = normalizeConfig({
      storage: {
        mode: "git",
        dataRoot: "C:/secret/data",
        snapshotPolicy: "pages_only",
        derivedDir: "C:/secret/derived",
        git: {
          localDir: "C:/secret/knowledge",
          branch: "kb/main",
          autoInit: false,
          commitStrategy: "manual",
          remote: {
            enabled: true,
            url: "https://github.com/Owner/Repo",
            syncMode: "afterCommit",
            retry: { max: 4, backoffMs: 900 },
          },
        },
        packs: [{ id: "team.pack", source: "local-dir", ref: "packs/team" }],
      },
    }).cfg;
    const dto = buildSettingsConfigDto(
      cfg,
      buildKnowledgeBaseDescriptors(cfg.knowledgeBases.custom),
    );
    expect(dto.storage).toEqual({
      mode: "git",
      snapshotPolicy: "pages_only",
      git: {
        branch: "kb/main",
        autoInit: false,
        commitStrategy: "manual",
        remote: {
          enabled: true,
          url: "https://github.com/Owner/Repo.git",
          syncMode: "afterCommit",
          retry: { max: 4, backoffMs: 900 },
        },
      },
      packsCount: 1,
      pathsCustomized: true,
    });
    const json = JSON.stringify(dto);
    expect(json).not.toContain("C:/secret");
    expect(json).not.toContain("packs/team");
  });

  it("exports shared storage validators consistent with normalization", () => {
    expect(normalizeStorageBranch(" feature/kb-1 ")).toBe("feature/kb-1");
    expect(normalizeStorageBranch("-evil")).toBeUndefined();
    expect(normalizeStorageBranch("a..b")).toBeUndefined();
    expect(isValidStorageRetryMax(0)).toBe(true);
    expect(isValidStorageRetryMax(10)).toBe(true);
    expect(isValidStorageRetryMax(11)).toBe(false);
    expect(isValidStorageRetryMax(1.5)).toBe(false);
    expect(isValidStorageRetryBackoffMs(100)).toBe(true);
    expect(isValidStorageRetryBackoffMs(60_000)).toBe(true);
    expect(isValidStorageRetryBackoffMs(99)).toBe(false);
    expect(isValidStorageRetryBackoffMs(Number.NaN)).toBe(false);
  });
});

describe("settings storage patch validation", () => {
  it("accepts allowlisted storage/git patches and normalizes URL and retry", () => {
    const res = validateSettingsPatch(
      {
        expectedRevision: 1,
        patch: {
          storage: {
            mode: "git",
            snapshotPolicy: "pages_only",
            git: {
              branch: " feature/kb ",
              commitStrategy: "manual",
              remote: {
                enabled: true,
                url: " https://github.com/Owner/Repo ",
                syncMode: "afterCommit",
                retry: { max: 5, backoffMs: 1234.8 },
              },
            },
          },
        },
      },
      ctx,
    );
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.value).toEqual({
        storage: {
          mode: "git",
          snapshotPolicy: "pages_only",
          git: {
            branch: "feature/kb",
            commitStrategy: "manual",
            remote: {
              enabled: true,
              url: "https://github.com/Owner/Repo.git",
              syncMode: "afterCommit",
              retry: { max: 5, backoffMs: 1234 },
            },
          },
        },
      });
    }
  });

  it("validates remote enabled/url across patch and current config", () => {
    const withUrl = normalizeConfig({
      storage: {
        git: { remote: { enabled: false, url: "https://github.com/o/r.git" } },
      },
    }).cfg.storage;
    const enable = validateSettingsPatch(
      { expectedRevision: 1, patch: { storage: { git: { remote: { enabled: true } } } } },
      { ...ctx, storage: withUrl },
    );
    expect(enable.ok).toBe(true);

    const enabled = normalizeConfig({
      storage: {
        git: { remote: { enabled: true, url: "https://github.com/o/r.git" } },
      },
    }).cfg.storage;
    const modeOnly = validateSettingsPatch(
      { expectedRevision: 1, patch: { storage: { mode: "git" } } },
      { ...ctx, storage: enabled },
    );
    expect(modeOnly.ok).toBe(true);

    const clearWhileEnabled = validateSettingsPatch(
      { expectedRevision: 1, patch: { storage: { git: { remote: { url: "" } } } } },
      { ...ctx, storage: enabled },
    );
    expect(clearWhileEnabled).toEqual({ ok: false, reason: "invalid_storage_remote_url" });

    const disableAndClear = validateSettingsPatch(
      {
        expectedRevision: 1,
        patch: { storage: { git: { remote: { enabled: false, url: "" } } } },
      },
      { ...ctx, storage: enabled },
    );
    expect(disableAndClear.ok).toBe(true);
  });

  it("rejects unknown keys, bad enums, invalid URLs/branches and out-of-range retry", () => {
    const badPatches: unknown[] = [
      "nope",
      {},
      { storage: "nope" },
      { storage: { mode: "cloud" } },
      { storage: { snapshotPolicy: "full" } },
      { storage: { git: {} } },
      { storage: { git: { localDir: "/tmp/x" } } },
      { storage: { git: { autoInit: false } } },
      { storage: { git: { branch: "-evil" } } },
      { storage: { git: { branch: "a..b" } } },
      { storage: { git: { commitStrategy: "auto" } } },
      { storage: { git: { remote: {} } } },
      { storage: { git: { remote: { enabled: "yes" } } } },
      { storage: { git: { remote: { enabled: true } } } },
      { storage: { git: { remote: { url: "https://user:pat@github.com/o/r.git" } } } },
      { storage: { git: { remote: { url: "http://github.com/o/r.git" } } } },
      { storage: { git: { remote: { url: "https://gitlab.com/o/r.git" } } } },
      { storage: { git: { remote: { url: "https://github.com/o/r/" } } } },
      { storage: { git: { remote: { url: "https://github.com/o/r?x=1" } } } },
      { storage: { git: { remote: { syncMode: "hourly" } } } },
      { storage: { git: { remote: { retry: {} } } } },
      { storage: { git: { remote: { retry: { max: 11 } } } } },
      { storage: { git: { remote: { retry: { max: -1 } } } } },
      { storage: { git: { remote: { retry: { max: 1.5 } } } } },
      { storage: { git: { remote: { retry: { backoffMs: 99 } } } } },
      { storage: { git: { remote: { retry: { backoffMs: 60_001 } } } } },
      { storage: { packs: [] } },
    ];
    for (const patch of badPatches) {
      const res = validateSettingsPatch({ expectedRevision: 1, patch }, ctx);
      expect(res.ok, JSON.stringify(patch)).toBe(false);
    }
  });
});
