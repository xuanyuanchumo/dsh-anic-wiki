// @vitest-environment jsdom
/**
 * 存储维护操作台视图测试（FR-61）：能力驱动按钮、busy 态、结果/审计展示、旧 Host 降级与错误态。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { fireEvent, render, screen } from "@testing-library/react";
import { MaintenancePanel } from "../../src/client/views/MaintenancePanel";
import { StatusPanel } from "../../src/client/views/StatusPanel";
import type { MaintenanceDto, MaintenanceRunDto } from "../../src/shared/maintenance-dto";
import type { StatusDto } from "../../src/shared/dto";

const GIT: MaintenanceDto = {
  mode: "git",
  capabilities: { rebuild: true, commit: false, sync: false, backup: true },
  audit: [
    {
      ts: "2026-12-22T08:00:00.000Z",
      action: "backup",
      ok: true,
      detail: "已生成备份 backups/a.tar.gz（4 个文件）",
      durationMs: 12,
    },
    {
      ts: "2026-12-22T07:00:00.000Z",
      action: "sync",
      ok: false,
      code: "AW_STORAGE_SYNC_NETWORK",
      detail: "远端网络不可达",
      durationMs: 30,
    },
  ],
  degraded: [],
};

const LOCAL: MaintenanceDto = {
  mode: "local",
  capabilities: { rebuild: true, commit: false, sync: false, backup: true },
  audit: [],
  degraded: [],
};

const RESULT: MaintenanceRunDto = {
  ok: true,
  action: "rebuild",
  ts: "2026-12-22T08:10:00.000Z",
  durationMs: 25,
  detail: "快照重建完成：恢复 2，移除 1，未变 1，失效 0，失败 0",
  maintenance: {
    ...GIT,
    audit: [
      {
        ts: "2026-12-22T08:10:00.000Z",
        action: "rebuild",
        ok: true,
        detail: "快照重建完成：恢复 2，移除 1，未变 1，失效 0，失败 0",
        durationMs: 25,
      },
      ...GIT.audit,
    ],
  },
};

describe("MaintenancePanel", () => {
  it("renders git actions with capability-driven disabled states and audit tail", () => {
    const onAction = vi.fn();
    render(
      <MaintenancePanel
        maintenance={GIT}
        err={null}
        loading={false}
        onRetry={() => undefined}
        onAction={onAction}
      />,
    );
    const panel = screen.getByRole("region", { name: "存储维护" });
    expect(panel.getAttribute("data-maintenance-mode")).toBe("git");
    expect(panel.textContent).toContain("Git 模式");
    expect(panel.textContent).toContain("提交不可用");
    expect(panel.textContent).toContain("同步不可用");
    expect(panel.textContent).toContain("backups/a.tar.gz");
    expect(panel.textContent).toContain("AW_STORAGE_SYNC_NETWORK");

    const rebuild = screen.getByRole("button", { name: "重建索引" }) as HTMLButtonElement;
    const backup = screen.getByRole("button", { name: "导出备份" }) as HTMLButtonElement;
    const commit = screen.getByRole("button", { name: "提交 Git" }) as HTMLButtonElement;
    const sync = screen.getByRole("button", { name: "同步远端" }) as HTMLButtonElement;
    expect(rebuild.disabled).toBe(false);
    expect(backup.disabled).toBe(false);
    expect(commit.disabled).toBe(true);
    expect(sync.disabled).toBe(true);
    fireEvent.click(rebuild);
    fireEvent.click(backup);
    expect(onAction).toHaveBeenCalledWith("rebuild");
    expect(onAction).toHaveBeenCalledWith("backup");
  });

  it("hides git-only actions in local mode and shows busy labels", () => {
    const { rerender } = render(
      <MaintenancePanel
        maintenance={LOCAL}
        err={null}
        loading={false}
        onRetry={() => undefined}
        onAction={() => undefined}
      />,
    );
    expect(screen.queryByRole("button", { name: "提交 Git" })).toBeNull();
    expect(screen.queryByRole("button", { name: "同步远端" })).toBeNull();
    expect(screen.getByText("本地目录模式")).toBeTruthy();

    rerender(
      <MaintenancePanel
        maintenance={GIT}
        err={null}
        loading={false}
        busy="rebuild"
        onRetry={() => undefined}
        onAction={() => undefined}
      />,
    );
    const busy = screen.getByRole("button", { name: "重建索引" }) as HTMLButtonElement;
    expect(busy.textContent).toContain("重建索引中");
    expect(busy.disabled).toBe(true);
    expect((screen.getByRole("button", { name: "导出备份" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("renders run result, failure result and legacy host degradation", () => {
    const { rerender } = render(
      <MaintenancePanel
        maintenance={RESULT.maintenance}
        err={null}
        loading={false}
        result={RESULT}
        onRetry={() => undefined}
        onAction={() => undefined}
      />,
    );
    const ok = screen.getByRole("status");
    expect(ok.getAttribute("data-maintenance-ok")).toBe("1");
    expect(ok.textContent).toContain("重建索引完成");
    expect(ok.textContent).toContain("恢复 2，移除 1");

    rerender(
      <MaintenancePanel
        maintenance={GIT}
        err={null}
        loading={false}
        result={{
          ok: false,
          action: "sync",
          ts: "2026-12-22T08:20:00.000Z",
          durationMs: 40,
          code: "AW_STORAGE_SYNC_AUTH",
          detail: "同步降级失败（认证失败）",
          maintenance: GIT,
        }}
        onRetry={() => undefined}
        onAction={() => undefined}
      />,
    );
    expect(screen.getByRole("status").getAttribute("data-maintenance-ok")).toBe("0");
    expect(screen.getByRole("status").textContent).toContain("同步远端未成功");

    rerender(
      <MaintenancePanel
        maintenance={null}
        err={{ code: "AW_NOT_FOUND", text: "接口不存在", fix: "升级插件" }}
        loading={false}
        onRetry={() => undefined}
        onAction={() => undefined}
      />,
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText(/旧版本降级/)).toBeTruthy();

    rerender(
      <MaintenancePanel
        maintenance={null}
        err={{ code: "AW_STORE_UNAVAILABLE", text: "存储维护服务暂不可用", fix: "稍后重试" }}
        loading={false}
        onRetry={() => undefined}
        onAction={() => undefined}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("存储维护服务暂不可用");
  });
});

describe("StatusPanel maintenance integration", () => {
  const status = {
    version: "0.11.0",
    degraded: [],
    host: { version: "0.3.0", degraded: [], caps: { available: 14, total: 14, missing: [] } },
    tools: { registered: 11, failed: 0, names: [] },
    ui: { enabled: true },
    evidence: { backend: "sqlite-fts5", documents: 0 },
    observability: { enabled: false, retentionDays: 30 },
    lastRecall: null,
    compilation: { vault: "available", pages: 0, proposalsPending: 0 },
    storage: {
      mode: "local",
      snapshotPolicy: "portable",
      packs: [],
      configuredPacks: 0,
      remote: { enabled: false, urlConfigured: false, syncMode: "off", active: false },
    },
  } as unknown as StatusDto;

  it("renders maintenance panel only when callbacks are provided", () => {
    const onMaintenance = vi.fn();
    const { rerender } = render(
      <StatusPanel
        status={status}
        err={null}
        loading={false}
        onRetry={() => undefined}
        maintenance={LOCAL}
        onRetryMaintenance={() => undefined}
        onMaintenanceAction={onMaintenance}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "重建索引" }));
    expect(onMaintenance).toHaveBeenCalledWith("rebuild");
    expect(screen.getByRole("region", { name: "存储与知识包" })).toBeTruthy();

    rerender(<StatusPanel status={status} err={null} loading={false} onRetry={() => undefined} />);
    expect(screen.queryByRole("region", { name: "存储维护" })).toBeNull();
  });
});
