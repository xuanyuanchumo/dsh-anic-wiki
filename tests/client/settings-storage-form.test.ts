/**
 * 设置页存储/Git 客户端草稿与最小 diff 单测（FR-51、FR-52）。
 */
import { describe, expect, it } from "vite-plus/test";
import { normalizeConfig } from "../../src/config-normalize";
import { buildKnowledgeBaseDescriptors } from "../../src/shared/knowledge-bases";
import { buildSettingsConfigDto } from "../../src/shared/settings";
import { buildSettingsPatch, draftFromSettingsConfig } from "../../src/client/settings-form";
import {
  buildStorageSettingsPatch,
  storageDraftFromConfig,
} from "../../src/client/settings-storage-form";

const cfg = normalizeConfig({
  storage: {
    mode: "local",
    git: {
      branch: "main",
      commitStrategy: "onApproval",
      remote: {
        enabled: false,
        url: "https://github.com/owner/repo.git",
        syncMode: "manual",
        retry: { max: 3, backoffMs: 500 },
      },
    },
  },
}).cfg;
const configDto = buildSettingsConfigDto(
  cfg,
  buildKnowledgeBaseDescriptors(cfg.knowledgeBases.custom),
);
const storageCfg = configDto.storage!;

describe("settings storage client draft", () => {
  it("builds defaults for old hosts and maps existing storage config", () => {
    expect(storageDraftFromConfig(undefined)).toMatchObject({
      mode: "local",
      snapshotPolicy: "portable",
      gitBranch: "main",
      gitCommitStrategy: "onApproval",
      remoteEnabled: false,
      remoteUrl: "",
      remoteSyncMode: "manual",
      remoteRetryMax: 3,
      remoteRetryBackoffMs: 500,
    });
    expect(storageDraftFromConfig(storageCfg)).toMatchObject({
      mode: "local",
      remoteUrl: "https://github.com/owner/repo.git",
      remoteRetryMax: 3,
    });
  });

  it("returns no patch when unchanged and minimal nested patch when edited", () => {
    const base = storageDraftFromConfig(storageCfg);
    expect(buildStorageSettingsPatch(base, storageCfg)).toEqual({ ok: true });

    const next = {
      ...base,
      mode: "git" as const,
      gitBranch: "feature/kb",
      gitCommitStrategy: "manual" as const,
      remoteEnabled: true,
      remoteUrl: "git@github.com:owner/repo2",
      remoteSyncMode: "afterCommit" as const,
      remoteRetryMax: 5,
      remoteRetryBackoffMs: 900,
    };
    const res = buildStorageSettingsPatch(next, storageCfg);
    expect(res).toEqual({
      ok: true,
      patch: {
        mode: "git",
        git: {
          branch: "feature/kb",
          commitStrategy: "manual",
          remote: {
            enabled: true,
            url: "git@github.com:owner/repo2.git",
            syncMode: "afterCommit",
            retry: { max: 5, backoffMs: 900 },
          },
        },
      },
    });
  });

  it("rejects invalid URL/branch/retry and enabling remote without URL", () => {
    const base = storageDraftFromConfig(storageCfg);
    expect(buildStorageSettingsPatch({ ...base, gitBranch: "-bad" }, storageCfg).ok).toBe(false);
    expect(
      buildStorageSettingsPatch(
        { ...base, remoteUrl: "https://user:tok@github.com/o/r" },
        storageCfg,
      ).ok,
    ).toBe(false);
    expect(buildStorageSettingsPatch({ ...base, remoteRetryMax: 11 }, storageCfg).ok).toBe(false);
    expect(buildStorageSettingsPatch({ ...base, remoteRetryBackoffMs: 50 }, storageCfg).ok).toBe(
      false,
    );
    const noUrlCfg = {
      ...storageCfg,
      git: { ...storageCfg.git, remote: { ...storageCfg.git.remote, url: "" } },
    };
    expect(
      buildStorageSettingsPatch({ ...base, remoteEnabled: true, remoteUrl: "" }, noUrlCfg).ok,
    ).toBe(false);
  });

  it("integrates with full settings patch only when storage config is present", () => {
    const draft = draftFromSettingsConfig(configDto);
    const built = buildSettingsPatch(
      { ...draft, storage: { ...draft.storage, snapshotPolicy: "pages_only" } },
      configDto,
    );
    expect(built).toEqual({ ok: true, patch: { storage: { snapshotPolicy: "pages_only" } } });

    const oldHostCfg = { ...configDto };
    delete oldHostCfg.storage;
    const oldDraft = draftFromSettingsConfig(oldHostCfg);
    const oldPatch = buildSettingsPatch(
      {
        ...oldDraft,
        storage: { ...oldDraft.storage, mode: "git" },
        llmEnabled: !oldDraft.llmEnabled,
      },
      oldHostCfg,
    );
    expect(oldPatch).toEqual({ ok: true, patch: { compilation: { llm: { enabled: true } } } });
  });
});
