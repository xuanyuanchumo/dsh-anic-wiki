/**
 * 第二十一轮（v0.20.0）FR-93 检索上下文客户端辅助：
 * 规范化/键值/查询参数编码与 invalid_filter 错误映射。
 */
import { describe, expect, it } from "vite-plus/test";
import { mapHttpError } from "../../src/client/api-errors";
import { searchQueryParams } from "../../src/client/api-query";
import {
  hasSearchContext,
  normalizeSearchContext,
  searchContextKey,
} from "../../src/client/search-context";

describe("round 21 search context client helpers", () => {
  it("normalizes optional context and omits blank fields", () => {
    expect(normalizeSearchContext({})).toEqual({});
    expect(normalizeSearchContext(undefined)).toEqual({});
    expect(
      normalizeSearchContext({
        language: " java ",
        version: " 21 ",
        environment: " ",
        asOf: " 2026-06-01 ",
      }),
    ).toEqual({ language: "java", version: "21", asOf: "2026-06-01" });
    expect(hasSearchContext({ environment: "  " })).toBe(false);
    expect(hasSearchContext({ language: "java" })).toBe(true);
    expect(searchContextKey({ language: "java", version: "21" })).toBe("java|21||");
  });

  it("encodes context query parameters without changing legacy empty requests", () => {
    const base = searchQueryParams("并发", 5, "general", "web", 2, "skill");
    expect(base).toEqual({
      q: "并发",
      limit: 5,
      kb: "general",
      sourceType: "web",
      page: 2,
      pageType: "skill",
    });
    const withContext = searchQueryParams("并发", 5, undefined, undefined, undefined, "all", {
      language: " java ",
      version: "21",
      environment: "prod",
      asOf: "2026-06-01",
    });
    expect(withContext).toEqual({
      q: "并发",
      limit: 5,
      language: "java",
      version: "21",
      environment: "prod",
      asOf: "2026-06-01",
    });
    expect(searchQueryParams("并发", 5, undefined, undefined, undefined, undefined, {})).toEqual({
      q: "并发",
      limit: 5,
    });
  });

  it("maps invalid_filter to an actionable Chinese error", () => {
    const err = mapHttpError(400, "invalid_filter");
    expect(err.code).toBe("AW_BAD_REQUEST");
    expect(err.message).toBe("检索筛选条件无效");
    expect(err.fix).toContain("版本号");
    expect(err.fix).toContain("时点格式");
  });
});
