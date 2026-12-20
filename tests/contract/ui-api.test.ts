/**
 * 共享只读 UI API 守卫与参数解析契约测试（Host/Client 共用）。
 */
import { describe, expect, it } from "vite-plus/test";
import {
  buildUiUrl,
  clampSearchLimit,
  isProposalDto,
  isHealthOverviewDto,
  isRecallTraceDto,
  isSearchResultDto,
  isStatusDto,
  isValidMaxSearchResults,
  isValidRefreshIntervalMs,
  normalizeRoutePrefix,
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
    expect(parseIntParam("1e2", 5, 10)).toBe(5);
    expect(parseIntParam("0x5", 5, 10)).toBe(5);
    expect(parseIntParam("+5", 5, 10)).toBe(5);
    expect(parseIntParam(" 7 ", 5, 10)).toBe(7);
    expect(normalizeRoutePrefix(" /api/ok/ ")).toBe("/api/ok");
    expect(normalizeRoutePrefix("/api/v1/kb")).toBe("/api/v1/kb");
    for (const bad of ["//evil", "///evil", "https://evil", "/api//kb", "/api/../x", "/", ""]) {
      expect(normalizeRoutePrefix(bad)).toBeUndefined();
    }
    expect(buildUiUrl("//evil", "status")).toBe("/api/anic-wiki/status");
    expect(buildUiUrl("https://evil", "status")).toBe("/api/anic-wiki/status");
    expect(isValidRefreshIntervalMs(0)).toBe(true);
    expect(isValidRefreshIntervalMs(500)).toBe(true);
    expect(isValidRefreshIntervalMs(60_000)).toBe(true);
    expect(isValidRefreshIntervalMs(499)).toBe(false);
    expect(isValidRefreshIntervalMs(60_001)).toBe(false);
    expect(isValidRefreshIntervalMs(500.5)).toBe(false);
    expect(isValidMaxSearchResults(1)).toBe(true);
    expect(isValidMaxSearchResults(10)).toBe(true);
    expect(isValidMaxSearchResults(0)).toBe(false);
    expect(isValidMaxSearchResults(11)).toBe(false);
    expect(isValidMaxSearchResults(3.5)).toBe(false);
    expect(parseQueryParam("  hello  ")).toBe("hello");
    expect(parseQueryParam("   ")).toBeNull();
    expect(parseQueryParam("x".repeat(501))).toBeNull();
    expect(parseQueryParam("😀".repeat(500))).toBe("😀".repeat(500));
    expect(parseQueryParam("😀".repeat(501))).toBeNull();
    expect(clampSearchLimit(100, 10)).toBe(10);
    expect(clampSearchLimit(0, 10)).toBe(1);
    expect(clampSearchLimit(50, 0)).toBe(10);
    expect(clampSearchLimit(50, Number.NaN)).toBe(10);
    expect(resolveUiPrefix()).toBe("/api/anic-wiki");
    const globals = globalThis as Record<string, unknown>;
    globals.__ANIC_WIKI_PREFIX__ = "//evil/api";
    expect(resolveUiPrefix()).toBe("/api/anic-wiki");
    globals.__ANIC_WIKI_PREFIX__ = " /api/custom/ ";
    expect(resolveUiPrefix()).toBe("/api/custom");
    Reflect.deleteProperty(globals, "__ANIC_WIKI_PREFIX__");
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
    const validHealth = {
      kb: "all",
      generatedAt: "2026-12-21T00:00:00.000Z",
      summary: { conflicts: 1, missingApplicability: 0, stale: 0 },
      conflictCandidates: [
        {
          kbId: "general",
          pageIds: ["g1", "g2"],
          titles: ["A", "B"],
          kind: "duplicate_topic",
          detail: "重复主题",
        },
      ],
      missingApplicability: [],
      staleCandidates: [],
      baselineDrift: null,
      degraded: [],
    };
    expect(isHealthOverviewDto(validHealth)).toBe(true);
    expect(
      isHealthOverviewDto({
        ...validHealth,
        conflictCandidates: [{ ...validHealth.conflictCandidates[0], kind: "other" }],
      }),
    ).toBe(false);
    expect(isHealthOverviewDto({ ...validHealth, summary: { conflicts: "1" } })).toBe(false);
    expect(isHealthOverviewDto({ ...validHealth, baselineDrift: { state: "changed" } })).toBe(
      false,
    );
    expect(
      isHealthOverviewDto({
        ...validHealth,
        baselineDrift: { state: "changed", affectedPageIds: [], detail: "x" },
      }),
    ).toBe(true);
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
    const bodyAbort = createUiApi(
      "/api/anic-wiki",
      async () =>
        ({
          ok: true,
          status: 200,
          json: async () => {
            throw new DOMException("aborted", "AbortError");
          },
        }) as unknown as Response,
    );
    await expect(bodyAbort.status()).rejects.toMatchObject({ name: "AbortError" });
    let seenInit: RequestInit | undefined;
    let seenUrl = "";
    const guarded = createUiApi("https://evil.example/base", async (url, init) => {
      seenUrl = url;
      seenInit = init;
      return new Response("{}", { status: 200 });
    });
    expect(guarded.prefix).toBe("/api/anic-wiki");
    await expect(guarded.status()).rejects.toMatchObject({ code: "AW_INTERNAL" });
    expect(seenUrl).toBe("/api/anic-wiki/status");
    expect(seenInit).toMatchObject({
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      referrerPolicy: "no-referrer",
      headers: { Accept: "application/json" },
    });

    const nonJson = (status: number, body = "<html>proxy error</html>") =>
      createUiApi(
        "/api/anic-wiki",
        async () => new Response(body, { status, headers: { "content-type": "text/html" } }),
      );
    await expect(nonJson(404).status()).rejects.toMatchObject({ code: "AW_NOT_FOUND" });
    await expect(nonJson(403).status()).rejects.toMatchObject({ code: "AW_FORBIDDEN" });
    await expect(nonJson(405).status()).rejects.toMatchObject({ code: "AW_BAD_REQUEST" });
    await expect(nonJson(503).status()).rejects.toMatchObject({ code: "AW_STORE_UNAVAILABLE" });
    await expect(nonJson(500).status()).rejects.toMatchObject({ code: "AW_INTERNAL" });
    await expect(nonJson(200).status()).rejects.toMatchObject({
      code: "AW_INTERNAL",
      message: "响应不是合法 JSON",
    });
  });

  it("forwards kb and sourceType in search URLs and maps invalid source type errors", async () => {
    let seenUrl = "";
    const api = createUiApi("/api/anic-wiki", async (url) => {
      seenUrl = url;
      return new Response(JSON.stringify({ items: [], truncated: false, degradedReasons: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    await api.search("预算", 5, undefined, "project", "web");
    expect(seenUrl).toBe(
      "/api/anic-wiki/search?q=%E9%A2%84%E7%AE%97&limit=5&kb=project&sourceType=web",
    );
    await api.search("预算", 5);
    expect(seenUrl).toBe("/api/anic-wiki/search?q=%E9%A2%84%E7%AE%97&limit=5");
    const bad = createUiApi(
      "/api/anic-wiki",
      async () =>
        new Response(JSON.stringify({ error: "invalid_source_type" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
    );
    await expect(bad.search("x", 5)).rejects.toMatchObject({
      code: "AW_BAD_REQUEST",
      message: "来源类型无效",
    });
  });
});
