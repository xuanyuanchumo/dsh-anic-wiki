/**
 * awiki_status 模型可见文本：事件接线与声明性假设必须显式暴露，避免静默失效不可观测。
 */
import { describe, expect, it } from "vite-plus/test";
import { createStatusTool } from "../../src/tools/status";
import type { ToolRuntime } from "../../src/tools/types";
import type { StatusDto } from "../../src/shared/dto";

function baseDto(overrides: Partial<StatusDto> = {}): StatusDto {
  return {
    version: "0.12.0",
    host: {
      version: "0.3.0-rc.4",
      caps: { available: 14, total: 14, missing: [] },
      degraded: [],
      assumed: ["preStep", "sessionEvent"],
    },
    evidence: { backend: "sqlite-fts5", documents: 1, chunks: 2 },
    compilation: { vault: "fs", pages: 0, proposalsPending: 0 },
    observability: { enabled: true, retentionDays: 30 },
    tools: { registered: 12, failed: 0 },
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

describe("awiki_status wiring visibility", () => {
  it("renders wiring and assumed capabilities in the model-visible text", async () => {
    const dto = baseDto();
    const tool = createStatusTool({ status: async () => dto } as unknown as ToolRuntime);
    const env = await tool.execute({});
    expect(env.ok).toBe(true);
    expect(env.text).toContain("含声明性假设 preStep,sessionEvent");
    expect(env.text).toContain("事件接线 召回已接线(2次)、捕获待验证");
  });

  it("omits wiring and assumed segments for legacy host DTOs", async () => {
    const { wiring: _wiring, ...legacy } = baseDto();
    const { assumed: _assumed, ...host } = legacy.host;
    const dto: StatusDto = { ...legacy, host };
    const tool = createStatusTool({ status: async () => dto } as unknown as ToolRuntime);
    const env = await tool.execute({});
    expect(env.ok).toBe(true);
    expect(env.text).not.toContain("事件接线");
    expect(env.text).not.toContain("声明性假设");
  });
});
