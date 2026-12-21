/**
 * 健康巡检 DTO 存储扩展项：透传、异常忽略与缺省兼容。
 */
import { describe, expect, it } from "vite-plus/test";
import { buildHealthOverview, loadHealthOverview } from "../../src/host/console-health";
import type { StorageHealthDto } from "../../src/shared/storage-dto";

const NOW = () => new Date("2026-12-22T00:00:00.000Z");

const storage: StorageHealthDto = {
  mode: "local",
  snapshotPolicy: "portable",
  summary: {
    snapshotMissing: 1,
    snapshotStale: 0,
    packDrift: 0,
    packFailed: 0,
    repoDiverged: false,
    worktreeDirty: false,
  },
  snapshotIssues: [{ docId: "0123456789abcdef", title: "doc", kind: "missing", detail: "缺失" }],
  packDrift: [],
  repo: null,
};

describe("health storage extension", () => {
  it("includes storage DTO only when provided", () => {
    const withStorage = buildHealthOverview({ pages: [], now: NOW, storage });
    expect(withStorage.storage).toEqual(storage);
    const without = buildHealthOverview({ pages: [], now: NOW });
    expect("storage" in without).toBe(false);
  });

  it("ignores storage probe failure and defaults to pages-only health", async () => {
    const ok = await loadHealthOverview(
      {
        listPages: async () => [],
        now: NOW,
        degraded: () => [],
        probeStorage: async () => storage,
      },
      undefined,
    );
    expect(ok.storage?.summary.snapshotMissing).toBe(1);
    const failed = await loadHealthOverview(
      {
        listPages: async () => [],
        now: NOW,
        degraded: () => [],
        probeStorage: async () => {
          throw new Error("storage probe down");
        },
      },
      undefined,
    );
    expect(failed.storage).toBeUndefined();
    expect(failed.summary).toEqual({ conflicts: 0, missingApplicability: 0, stale: 0 });
  });
});
