/**
 * 配置规范化单测：治理/可观测/审计字段、旧别名兼容、UI 路由前缀与刷新/检索范围（0 表示关闭轮询）。
 */
import { describe, expect, it } from "vite-plus/test";
import { normalizeConfig } from "../../src/config";

describe("config canonical fields & alias", () => {
  it("normalizes governance/observability/audit and supports legacy alias", () => {
    const bad = normalizeConfig({
      governance: { approvalRequired: false, proposalRetentionDays: 0, proposalMaxCount: 9999 },
      observability: { enabled: "yes", sessionRecords: false },
      ui: { routePrefix: "/api/ok/" },
    });
    expect(bad.cfg.governance).toEqual({
      approvalRequired: true,
      proposalRetentionDays: 7,
      proposalMaxCount: 50,
    });
    expect(bad.cfg.observability).toEqual({ enabled: true, retentionDays: 30 });
    expect(bad.cfg.audit.sessionRecords).toBe(false);
    expect(bad.cfg.ui.routePrefix).toBe("/api/ok");
    expect(bad.degraded).toEqual(
      expect.arrayContaining([
        "config:governance.approvalRequired",
        "config:governance.proposalRetentionDays",
        "config:governance.proposalMaxCount",
        "config:observability.enabled",
      ]),
    );
    expect(
      normalizeConfig({ observability: { sessionRecords: false } }).cfg.audit.sessionRecords,
    ).toBe(false);
    expect(
      normalizeConfig({ observability: { sessionRecords: false }, audit: { sessionRecords: true } })
        .cfg.audit.sessionRecords,
    ).toBe(true);
    const flags = normalizeConfig({});
    expect(flags.cfg.governance.approvalRequired).toBe(true);
    expect(flags.cfg.audit.sessionRecords).toBe(true);
    expect(flags.degraded).toEqual([]);
  });

  it("validates UI route prefix and refresh/max ranges with 0 as polling-off", () => {
    const fallbackUi = normalizeConfig({}).cfg.ui;
    const zero = normalizeConfig({ ui: { refreshIntervalMs: 0 } });
    expect(zero.cfg.ui.refreshIntervalMs).toBe(0);
    expect(zero.degraded).toEqual([]);
    const bounds = normalizeConfig({ ui: { refreshIntervalMs: 500, maxSearchResults: 10 } });
    expect(bounds.cfg.ui.refreshIntervalMs).toBe(500);
    expect(bounds.cfg.ui.maxSearchResults).toBe(10);
    expect(bounds.degraded).toEqual([]);
    const bad = normalizeConfig({
      ui: { routePrefix: "//", refreshIntervalMs: 499, maxSearchResults: 0 },
    });
    expect(bad.cfg.ui.routePrefix).toBe(fallbackUi.routePrefix);
    expect(bad.cfg.ui.refreshIntervalMs).toBe(5000);
    expect(bad.cfg.ui.maxSearchResults).toBe(10);
    expect(bad.degraded).toEqual(
      expect.arrayContaining([
        "config:ui.routePrefix",
        "config:ui.refreshIntervalMs",
        "config:ui.maxSearchResults",
      ]),
    );
    const high = normalizeConfig({ ui: { refreshIntervalMs: 60001, maxSearchResults: 11 } });
    expect(high.cfg.ui.refreshIntervalMs).toBe(5000);
    expect(high.cfg.ui.maxSearchResults).toBe(10);
    expect(high.degraded).toEqual(
      expect.arrayContaining(["config:ui.refreshIntervalMs", "config:ui.maxSearchResults"]),
    );
    const decimal = normalizeConfig({
      ui: { refreshIntervalMs: 1000.5, maxSearchResults: 3.5, routePrefix: "//evil/api" },
    });
    expect(decimal.cfg.ui.refreshIntervalMs).toBe(5000);
    expect(decimal.cfg.ui.maxSearchResults).toBe(10);
    expect(decimal.cfg.ui.routePrefix).toBe(fallbackUi.routePrefix);
    expect(decimal.degraded).toEqual(
      expect.arrayContaining([
        "config:ui.refreshIntervalMs",
        "config:ui.maxSearchResults",
        "config:ui.routePrefix",
      ]),
    );
  });
});
