// @vitest-environment jsdom
/**
 * 状态页事件接线与假设能力呈现测试（ANIC-69 P1-1 闭环）。
 */
import { describe, expect, it } from "vite-plus/test";
import { render, screen } from "@testing-library/react";
import { StatusPanel } from "../../src/client/views/StatusPanel";
import type { StatusDto } from "../../src/shared/dto";

function dto(overrides: Partial<StatusDto> = {}): StatusDto {
  return {
    version: "0.11.0",
    host: {
      version: "0.3.0-rc.4",
      caps: { available: 14, total: 14, missing: [] },
      degraded: [],
      assumed: ["preStep", "sessionEvent"],
    },
    evidence: { backend: "sqlite-fts5", documents: 1, chunks: 2 },
    compilation: { vault: "fs", pages: 0, proposalsPending: 0 },
    observability: { enabled: true, retentionDays: 30 },
    tools: { registered: 11, failed: 0 },
    lastRecall: null,
    degraded: [],
    ui: { enabled: true, reason: "" },
    wiring: {
      recallWired: true,
      captureWired: false,
      preStepSeen: 2,
      firstPreStepAt: "2026-12-23T00:00:00.000Z",
      firstSessionEventAt: null,
    },
    ...overrides,
  };
}

describe("StatusPanel wiring visibility", () => {
  it("shows wiring state and declared assumptions", () => {
    const { container } = render(
      <StatusPanel status={dto()} err={null} onRetry={() => undefined} loading={false} />,
    );
    expect(screen.getByText("事件接线")).toBeTruthy();
    expect(screen.getByText(/召回 已接线（2 次）/)).toBeTruthy();
    expect(screen.getByText(/捕获 待验证/)).toBeTruthy();
    expect(screen.getByText(/含声明性假设：preStep,sessionEvent/)).toBeTruthy();
    expect(container.querySelector('[data-wiring-status="pending"]')).toBeTruthy();
  });

  it("marks fully wired hosts and tolerates legacy DTOs without wiring", () => {
    const wired = dto({
      wiring: {
        recallWired: true,
        captureWired: true,
        preStepSeen: 1,
        firstPreStepAt: "2026-12-23T00:00:00.000Z",
        firstSessionEventAt: "2026-12-23T00:00:01.000Z",
      },
    });
    const { container, rerender } = render(
      <StatusPanel status={wired} err={null} onRetry={() => undefined} loading={false} />,
    );
    expect(container.querySelector('[data-wiring-status="wired"]')).toBeTruthy();
    const { wiring: _wiring, ...legacy } = dto();
    rerender(<StatusPanel status={legacy} err={null} onRetry={() => undefined} loading={false} />);
    expect(screen.queryByText("事件接线")).toBeNull();
  });
});
