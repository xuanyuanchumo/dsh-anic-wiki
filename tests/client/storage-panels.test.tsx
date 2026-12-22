// @vitest-environment jsdom
/**
 * 客户端存储状态/知识包摘要与健康巡检存储体检区只读渲染测试。
 */
import { describe, expect, it } from "vite-plus/test";
import { render, screen } from "@testing-library/react";
import { HealthPanel } from "../../src/client/views/HealthPanel";
import { StatusPanel } from "../../src/client/views/StatusPanel";
import type { HealthOverviewDto, StatusDto } from "../../src/shared/dto";

const status: StatusDto = {
  version: "0.7.0",
  host: {
    version: "0.3.0-rc.4",
    caps: { available: 14, total: 14, missing: [] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 8, chunks: 16 },
  compilation: { vault: "fs", pages: 0, proposalsPending: 0 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 11, failed: 0 },
  lastRecall: null,
  degraded: [],
  ui: { enabled: true, reason: "" },
  storage: {
    mode: "git",
    snapshotPolicy: "portable",
    packs: [
      {
        id: "anic-wiki.starter",
        version: "1.0.0",
        source: "release-asset",
        ok: true,
        entries: 8,
        imported: 0,
        replaced: 0,
        unchanged: 8,
        failed: 0,
      },
      {
        id: "custom.broken",
        source: "local-dir",
        ok: false,
        entries: 0,
        imported: 0,
        replaced: 0,
        unchanged: 0,
        failed: 1,
        reason: "AW_PACK_INVALID",
      },
    ],
    git: {
      initialized: true,
      readOnly: false,
      branch: "main",
      remoteEnabled: false,
      syncMode: "manual",
      lastSync: null,
    },
    vectorCache: { entries: 12, bytes: 2048, models: 1 },
  },
};

const storageHealth: HealthOverviewDto["storage"] = {
  mode: "git",
  snapshotPolicy: "portable",
  summary: {
    snapshotMissing: 1,
    snapshotStale: 0,
    packDrift: 1,
    packFailed: 1,
    repoDiverged: true,
    worktreeDirty: true,
  },
  snapshotIssues: [
    { docId: "0123456789abcdef", title: "示例文档", kind: "missing", detail: "证据快照文件缺失" },
  ],
  packDrift: [
    {
      packId: "anic-wiki.starter",
      version: "1.0.0",
      kind: "version_changed",
      detail: "运行版本 1.0.0 与锁定版本 1.0.1 不一致",
    },
  ],
  repo: {
    initialized: true,
    readOnly: false,
    remoteEnabled: true,
    branch: "main",
    dirty: true,
    ahead: 1,
    behind: 1,
    diverged: true,
    detail: "与上次同步基线分叉：本地领先 1 个提交且落后 1 个提交",
  },
};

const health: HealthOverviewDto = {
  kb: "all",
  generatedAt: "2026-12-22T00:00:00.000Z",
  summary: { conflicts: 0, missingApplicability: 0, stale: 0 },
  conflictCandidates: [],
  missingApplicability: [],
  staleCandidates: [],
  baselineDrift: null,
  storage: storageHealth,
  degraded: [],
};

describe("storage panels", () => {
  it("renders remote summary and last sync outcome in StatusPanel", () => {
    const withRemote: StatusDto = {
      ...status,
      storage: {
        mode: "git",
        snapshotPolicy: "portable",
        packs: status.storage?.packs ?? [],
        remote: { enabled: true, urlConfigured: true, syncMode: "manual", active: true },
        git: {
          initialized: true,
          readOnly: false,
          branch: "main",
          remoteEnabled: true,
          syncMode: "manual",
          lastSync: {
            status: "degraded",
            code: "AW_STORAGE_SYNC_NETWORK",
            ahead: 1,
            behind: 0,
            attempts: 2,
          },
        },
        vectorCache: { entries: 12, bytes: 2048, models: 1 },
      },
    };
    const { unmount } = render(
      <StatusPanel status={withRemote} err={null} loading={false} onRetry={() => undefined} />,
    );
    expect(screen.getByText("已启用（仅手动）")).toBeTruthy();
    expect(
      screen.getByText(/最近同步：降级 · AW_STORAGE_SYNC_NETWORK · 领先 1\/落后 0 · 尝试 2 次/),
    ).toBeTruthy();
    unmount();

    const localConfigured: StatusDto = {
      ...status,
      storage: {
        mode: "local",
        snapshotPolicy: "portable",
        packs: [],
        remote: { enabled: true, urlConfigured: true, syncMode: "onStartup", active: false },
      },
    };
    render(
      <StatusPanel status={localConfigured} err={null} loading={false} onRetry={() => undefined} />,
    );
    expect(screen.getByText("需切 Git 模式并重载")).toBeTruthy();
  });

  it("renders storage mode, packs and vector cache summary in StatusPanel", () => {
    render(<StatusPanel status={status} err={null} loading={false} onRetry={() => undefined} />);
    expect(screen.getByText("存储与知识包")).toBeTruthy();
    expect(screen.getByText(/本地 git/)).toBeTruthy();
    expect(screen.getByText(/12 条/)).toBeTruthy();
    expect(screen.getByText(/anic-wiki\.starter 1\.0\.0 · 正常 8 篇/)).toBeTruthy();
    expect(screen.getByText(/custom\.broken · 失败（AW_PACK_INVALID）/)).toBeTruthy();
  });

  it("renders read-only storage health candidates in HealthPanel", () => {
    render(
      <HealthPanel
        health={health}
        err={null}
        loading={false}
        kbFilter="all"
        kbOptions={[]}
        onKbFilterChange={() => undefined}
        onRetry={() => undefined}
      />,
    );
    expect(screen.getByText("存储体检")).toBeTruthy();
    expect(screen.getByText("示例文档")).toBeTruthy();
    expect(screen.getByText("快照缺失")).toBeTruthy();
    expect(screen.getByText("知识包漂移")).toBeTruthy();
    expect(screen.getByText("仓库分叉候选")).toBeTruthy();
    expect(screen.getByText(/3 项候选待复核/)).toBeTruthy();
  });
});
