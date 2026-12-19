/**
 * 共享只读 UI API 守卫与参数解析契约测试（Host/Client 共用）。
 */
import { describe, expect, it } from "vite-plus/test";
import {
  buildUiUrl,
  clampSearchLimit,
  isProposalDto,
  isRecallTraceDto,
  isSearchResultDto,
  isStatusDto,
  parseQueryParam,
  parseIntParam,
} from "../../src/shared/ui-api";
import { createUiApi, UiApiError, resolveUiPrefix } from "../../src/client/api";
import { TOOL_NAMES } from "../../src/contracts/tools";
import { ERROR_CODES } from "../../src/contracts/errors";

describe("ui-api helpers", () => {
  it("builds same-origin relative URLs and clamps params", () => {
    expect(buildUiUrl("/api/anic-wiki", "status")).toBe("/api/anic-wiki/status");
    expect(buildUiUrl("/api/anic-wiki/", "search", { q: "知识 库", limit: 5 })).toBe(
      "/api/anic-wiki/search?q=%E7%9F%A5%E8%AF%86+%E5%BA%93&limit=5",
    );
    expect(parseIntParam("99", 5, 10)).toBe(10);
    expect(parseIntParam("abc", 5, 10)).toBe(5);
    expect(parseIntParam("0", 5, 10)).toBe(5);
    expect(parseIntParam("2.5", 5, 10)).toBe(5);
    expect(parseQueryParam("  hello  ")).toBe("hello");
    expect(parseQueryParam("   ")).toBeNull();
    expect(parseQueryParam("x".repeat(501))).toBeNull();
    expect(parseQueryParam("😀".repeat(500))).toBe("😀".repeat(500));
    expect(parseQueryParam("😀".repeat(501))).toBeNull();
    expect(clampSearchLimit(100, 10)).toBe(10);
    expect(clampSearchLimit(0, 10)).toBe(1);
    expect(resolveUiPrefix()).toBe("/api/anic-wiki");
  });

  it("validates DTO guards conservatively", () => {
    expect(isSearchResultDto({ items: [], truncated: false, degradedReasons: [] })).toBe(true);
    expect(isSearchResultDto({ items: "bad" })).toBe(false);
    expect(isSearchResultDto({ items: [], truncated: false, degradedReasons: [1] })).toBe(false);
    expect(isRecallTraceDto({ items: [] })).toBe(true);
    expect(isRecallTraceDto({ items: [{ traceId: "x", route: "bad" }] })).toBe(false);
    expect(isProposalDto({ items: [], truncated: false, degraded: [] })).toBe(true);
    expect(
      isProposalDto({
        items: [{ proposalId: "p", status: "unknown" }],
        truncated: false,
        degraded: [],
      }),
    ).toBe(false);
    const validStatus = {
      version: "0.1.0",
      host: {
        version: "0.3.0-rc.4",
        caps: { available: 11, total: 12, missing: ["sessionRecords"] },
        degraded: [],
      },
      evidence: { backend: "sqlite-fts5", documents: 1, chunks: 2 },
      compilation: { vault: "fs", pages: 0, proposalsPending: 0 },
      observability: { enabled: true, retentionDays: 30 },
      tools: { registered: 10, failed: 0 },
      lastRecall: null,
      degraded: [],
      ui: { enabled: true, reason: "" },
    };
    expect(isStatusDto(validStatus)).toBe(true);
    expect(isStatusDto({ ...validStatus, host: {} })).toBe(false);
    expect(isStatusDto({ ...validStatus, tools: { registered: "10", failed: 0 } })).toBe(false);
    expect(
      isStatusDto({ ...validStatus, evidence: { backend: "weird", documents: 0, chunks: 0 } }),
    ).toBe(false);
    expect(
      isStatusDto({
        ...validStatus,
        lastRecall: {
          traceId: "t",
          sessionHash: "h",
          turn: 1,
          route: "evidence",
          reason: "r",
          latencyMs: 1,
          tokens: { evidence: 1, wiki: 0, total: 1 },
          droppedIds: [],
          degraded: false,
          createdAt: "2026-12-19T00:00:00.000Z",
        },
      }),
    ).toBe(true);
    expect(isStatusDto({})).toBe(false);
    expect(TOOL_NAMES).toHaveLength(10);
    expect(ERROR_CODES).toContain("NOT_APPROVED");
  });

  it("maps HTTP error statuses to domain error codes", async () => {
    const api = createUiApi(
      "/api/anic-wiki",
      async () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }),
    );
    await expect(api.status()).rejects.toMatchObject({ code: "AW_FORBIDDEN" });
    const bad = createUiApi(
      "/api/anic-wiki",
      async () => new Response("not json", { status: 200 }),
    );
    await expect(bad.status()).rejects.toBeInstanceOf(UiApiError);
    const offline = createUiApi("/api/anic-wiki", async () => {
      throw new TypeError("network down");
    });
    await expect(offline.status()).rejects.toMatchObject({ code: "AW_STORE_UNAVAILABLE" });
  });
});
