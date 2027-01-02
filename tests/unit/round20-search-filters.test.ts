/**
 * 第二十轮（v0.19.0）FR-92 统一检索过滤口径与 DTO 校验：
 * parseWikiSearchFilters 复用 type/pageType 校验、asOf/版本/上下文规范化；
 * isSearchResultDto 接受新增可选适用性/上下文/过滤字段并拒绝畸形结构。
 */
import { describe, expect, it } from "vite-plus/test";
import { DomainError } from "../../src/contracts/errors";
import { isSearchResultDto } from "../../src/shared/ui-api";
import type { SearchResultDto } from "../../src/shared/dto";
import { parseWikiSearchFilters } from "../../src/tools/wiki-search-filters";

function expectBad(fn: () => unknown, part: string): void {
  try {
    fn();
  } catch (err) {
    expect(err).toBeInstanceOf(DomainError);
    expect((err as DomainError).code).toBe("AW_BAD_REQUEST");
    expect((err as DomainError).message).toContain(part);
    return;
  }
  throw new Error(`expected AW_BAD_REQUEST containing ${part}`);
}

const baseResult: SearchResultDto = {
  items: [],
  truncated: false,
  degradedReasons: [],
  wikiItems: [
    {
      pageId: "p-skill",
      title: "Java 17 技能",
      type: "skill",
      summary: "摘要",
      score: 0.9,
      kbId: "experience",
      appliesTo: { language: "java", versionRange: ">=17 <18" },
      applicabilityMismatch: true,
      applicabilityReasons: ["version 21 ∉ >=17 <18"],
    },
  ],
  wikiTotal: 1,
  wikiQueryContext: { language: "java", version: "21" },
  wikiAsOf: "2026-06-01T00:00:00.000Z",
  wikiIneligiblePageIds: ["p-old"],
};

describe("round 20 wiki search filters", () => {
  it("normalizes valid filters for both pageType and memory-search type keys", () => {
    const filters = parseWikiSearchFilters(
      {
        pageType: "skill",
        asOf: "2027-01-01",
        language: "Java",
        version: "v17",
        environment: "Browser",
      },
      "pageType",
    );
    expect(filters).toEqual({
      pageType: "skill",
      asOf: "2027-01-01T00:00:00.000Z",
      queryContext: { language: "java", version: "17", environment: "browser" },
    });
    expect(parseWikiSearchFilters({ type: "concept" }, "type")).toEqual({
      pageType: "concept",
      queryContext: {},
    });
    expect(parseWikiSearchFilters({}, "pageType")).toEqual({ queryContext: {} });
  });

  it("rejects invalid pageType/asOf/version with AW_BAD_REQUEST", () => {
    expectBad(() => parseWikiSearchFilters({ pageType: "bogus" }, "pageType"), "未知页面类型");
    expectBad(() => parseWikiSearchFilters({ pageType: 17 }, "pageType"), "pageType 必须为字符串");
    expectBad(() => parseWikiSearchFilters({ asOf: "2026-13-40" }, "pageType"), "asOf 非合法");
    expectBad(() => parseWikiSearchFilters({ asOf: 20270101 }, "pageType"), "asOf 必须为字符串");
    expectBad(() => parseWikiSearchFilters({ version: "latest" }, "pageType"), "version 非合法");
    expectBad(
      () => parseWikiSearchFilters({ language: "x".repeat(33) }, "pageType"),
      "language 超过最大长度 32",
    );
  });

  it("validates optional applicability/context fields in SearchResultDto guard", () => {
    expect(isSearchResultDto(baseResult)).toBe(true);
    expect(isSearchResultDto({ ...baseResult, wikiItems: undefined })).toBe(true);
    expect(
      isSearchResultDto({
        ...baseResult,
        wikiItems: [{ ...baseResult.wikiItems![0]!, applicabilityReasons: "bad" }],
      }),
    ).toBe(false);
    expect(
      isSearchResultDto({
        ...baseResult,
        wikiItems: [{ ...baseResult.wikiItems![0]!, applicabilityMismatch: "yes" }],
      }),
    ).toBe(false);
    expect(isSearchResultDto({ ...baseResult, wikiQueryContext: { version: 17 } })).toBe(false);
    expect(isSearchResultDto({ ...baseResult, wikiIneligiblePageIds: [7] })).toBe(false);
  });
});
