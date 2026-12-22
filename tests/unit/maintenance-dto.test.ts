/**
 * 存储维护共享 DTO 与守卫单测（FR-61）：请求白名单校验、响应守卫边界与审计长度/编码限制。
 */
import { describe, expect, it } from "vite-plus/test";
import {
  isMaintenanceAuditDto,
  isMaintenanceDto,
  isMaintenanceRunDto,
  validateMaintenanceRequest,
  type MaintenanceDto,
} from "../../src/shared/maintenance-dto";

const BASE: MaintenanceDto = {
  mode: "git",
  capabilities: { rebuild: true, commit: true, sync: true, backup: true },
  audit: [
    {
      ts: "2026-12-22T08:00:00.000Z",
      action: "backup",
      ok: true,
      detail: "已生成备份 backups/a.tar.gz",
      durationMs: 12,
    },
  ],
  degraded: [],
};

describe("maintenance request validation", () => {
  it("accepts only whitelisted action and rejects extra keys or bad values", () => {
    expect(validateMaintenanceRequest({ action: "rebuild" })).toEqual({
      ok: true,
      value: { action: "rebuild" },
    });
    for (const action of ["commit", "sync", "backup"]) {
      expect(validateMaintenanceRequest({ action }).ok).toBe(true);
    }
    expect(validateMaintenanceRequest(null).ok).toBe(false);
    expect(validateMaintenanceRequest([]).ok).toBe(false);
    expect(validateMaintenanceRequest({ action: "restore" }).ok).toBe(false);
    expect(validateMaintenanceRequest({ action: "rebuild", extra: 1 }).ok).toBe(false);
    expect(validateMaintenanceRequest("backup").ok).toBe(false);
  });
});

describe("maintenance response guards", () => {
  it("validates snapshot and run DTOs", () => {
    expect(isMaintenanceDto(BASE)).toBe(true);
    expect(isMaintenanceDto({ ...BASE, mode: "cloud" })).toBe(false);
    expect(isMaintenanceDto({ ...BASE, capabilities: { rebuild: true, commit: true } })).toBe(
      false,
    );
    expect(
      isMaintenanceDto({ ...BASE, audit: Array.from({ length: 21 }, () => BASE.audit[0]) }),
    ).toBe(false);
    expect(isMaintenanceDto({ ...BASE, degraded: ["x"] })).toBe(true);
    expect(isMaintenanceDto({ ...BASE, degraded: Array.from({ length: 21 }, () => "x") })).toBe(
      false,
    );

    const run = {
      ok: true,
      action: "backup",
      ts: BASE.audit[0]!.ts,
      durationMs: 12,
      detail: "已生成备份",
      maintenance: BASE,
    };
    expect(isMaintenanceRunDto(run)).toBe(true);
    expect(isMaintenanceRunDto({ ...run, ok: false, code: "AW_DEGRADED" })).toBe(true);
    expect(isMaintenanceRunDto({ ...run, code: "bad code" })).toBe(false);
    expect(isMaintenanceRunDto({ ...run, durationMs: -1 })).toBe(false);
    expect(isMaintenanceRunDto({ ...run, action: "delete" })).toBe(false);
    expect(isMaintenanceRunDto({ ...run, detail: "x".repeat(401) })).toBe(false);
    expect(isMaintenanceRunDto({ ...run, maintenance: null })).toBe(false);
  });

  it("rejects malformed audit entries", () => {
    const entry = BASE.audit[0]!;
    expect(isMaintenanceAuditDto(entry)).toBe(true);
    expect(isMaintenanceAuditDto({ ...entry, code: "AW_STORAGE_SYNC_NETWORK" })).toBe(true);
    expect(isMaintenanceAuditDto({ ...entry, code: "has space" })).toBe(false);
    expect(isMaintenanceAuditDto({ ...entry, action: "migrate" })).toBe(false);
    expect(isMaintenanceAuditDto({ ...entry, durationMs: Number.NaN })).toBe(false);
    expect(isMaintenanceAuditDto({ ...entry, detail: 3 })).toBe(false);
  });
});
