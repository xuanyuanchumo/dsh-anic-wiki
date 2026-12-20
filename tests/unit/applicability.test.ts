/**
 * 适用性/as-of 治理纯函数测试：版本范围解析、时点资格、软降权评估、上下文推断与字段合并。
 */
import { describe, expect, it } from "vite-plus/test";
import {
  evaluateApplicability,
  evaluateEligibility,
  inferQueryContext,
  isApplicabilityMissing,
  isValidVersionRange,
  mergeApplicabilityFields,
  normalizeApplicabilityToken,
  normalizeIsoTimestamp,
  parseVersion,
  parseVersionRange,
  sanitizeQueryContext,
  validateAppliesTo,
  versionMatchesRange,
} from "../../src/shared/applicability";

describe("applicability version ranges", () => {
  it("parses and matches comparator/caret/tilde/wildcard/OR ranges", () => {
    expect(parseVersion("v17")).toEqual([17, 0, 0, 0]);
    expect(parseVersion("17.0.2")).toEqual([17, 0, 2, 0]);
    expect(parseVersion("17.x")).toBeUndefined();
    expect(isValidVersionRange(">=17 <21")).toBe(true);
    expect(versionMatchesRange("17.0.9", ">=17 <21")).toBe(true);
    expect(versionMatchesRange("21.0.0", ">=17 <21")).toBe(false);
    expect(versionMatchesRange("1.2.9", "^1.2.3")).toBe(true);
    expect(versionMatchesRange("2.0.0", "^1.2.3")).toBe(false);
    expect(versionMatchesRange("1.2.9", "~1.2")).toBe(true);
    expect(versionMatchesRange("1.3.0", "~1.2")).toBe(false);
    expect(versionMatchesRange("17.5.1", "17.x")).toBe(true);
    expect(versionMatchesRange("18.0.0", "17.x")).toBe(false);
    expect(versionMatchesRange("11.0.0", ">=8 <12 || >=17 <21")).toBe(true);
    expect(versionMatchesRange("15.0.0", ">=8 <12 || >=17 <21")).toBe(false);
    expect(versionMatchesRange("17.1.0", "17")).toBe(true);
    expect(versionMatchesRange("bad", ">=17")).toBe(false);
  });

  it("rejects malformed or oversized ranges", () => {
    expect(parseVersionRange("")).toBeUndefined();
    expect(parseVersionRange(">=17 ||")).toBeUndefined();
    expect(parseVersionRange("~>17")).toBeUndefined();
    expect(parseVersionRange(">=" + "9".repeat(80))).toBeUndefined();
    expect(parseVersionRange("^1.x")).toBeUndefined();
  });
});

describe("eligibility and applicability evaluation", () => {
  const NOW = "2026-12-20T00:00:00.000Z";
  it("evaluates as-of eligibility with superseded/validUntil/validFrom", () => {
    expect(evaluateEligibility({ supersededBy: "new-page" }, undefined, NOW).eligible).toBe(false);
    expect(
      evaluateEligibility({ validUntil: "2026-12-20T00:00:00.000Z" }, undefined, NOW).eligible,
    ).toBe(false);
    expect(
      evaluateEligibility({ validUntil: "2026-12-21T00:00:00.000Z" }, undefined, NOW).eligible,
    ).toBe(true);
    expect(evaluateEligibility({ validFrom: "2027-01-01" }, undefined, NOW).eligible).toBe(false);
    expect(evaluateEligibility({ validFrom: "2027-01-01" }, "2027-06-01", NOW).eligible).toBe(true);
    expect(evaluateEligibility({ validFrom: "2026-01-01" }, "2025-01-01", NOW).eligible).toBe(
      false,
    );
    // 损坏日期 fail-open，不误删召回
    expect(evaluateEligibility({ validUntil: "not-a-date" }, undefined, NOW).eligible).toBe(true);
  });

  it("soft-evaluates version/language/environment mismatches without deleting", () => {
    expect(
      evaluateApplicability({ language: "java", versionRange: ">=17 <21" }, undefined),
    ).toEqual({
      mismatch: false,
      reasons: [],
    });
    expect(
      evaluateApplicability(
        { language: "JDK", versionRange: ">=17 <21", environment: "browser" },
        { language: "java", version: "21", environment: "node" },
      ),
    ).toEqual({
      mismatch: true,
      reasons: ["version 21 ∉ >=17 <21", "environment node ≠ browser"],
    });
    expect(
      evaluateApplicability(
        { language: "java", versionRange: ">=17 <21" },
        { language: "java", version: "17.0.5" },
      ).mismatch,
    ).toBe(false);
    // 无法解析的查询版本不误降权
    expect(
      evaluateApplicability({ versionRange: ">=17" }, { version: "not-semver" }).mismatch,
    ).toBe(false);
  });

  it("validates and normalizes appliesTo", () => {
    const ok = validateAppliesTo({
      language: "JDK",
      versionRange: ">=17 <21",
      environment: "NodeJS",
    });
    expect(ok).toEqual({
      ok: true,
      value: { language: "java", versionRange: ">=17 <21", environment: "node" },
      errors: [],
    });
    expect(validateAppliesTo({ versionRange: "bogus" }).ok).toBe(false);
    expect(validateAppliesTo({ extra: "x" }).ok).toBe(false);
    expect(validateAppliesTo("java").ok).toBe(false);
    expect(validateAppliesTo({ language: 42 }).ok).toBe(false);
    expect(validateAppliesTo({ language: "  " }).value).toBeUndefined();
  });

  it("normalizes timestamps, query context and infers language version", () => {
    expect(normalizeIsoTimestamp("2026-12-20")).toBe("2026-12-20T00:00:00.000Z");
    expect(normalizeIsoTimestamp("2026-12-20T08:30:00+08:00")).toBe("2026-12-20T00:30:00.000Z");
    expect(normalizeIsoTimestamp("yesterday")).toBeUndefined();
    expect(normalizeApplicabilityToken("ReactJS")).toBe("react");
    expect(
      sanitizeQueryContext({ language: "Node.js", version: "v20", environment: "Docker" }),
    ).toEqual({
      language: "node",
      version: "20",
      environment: "docker",
    });
    expect(sanitizeQueryContext({ version: "bad", language: "x".repeat(40) })).toEqual({});
    expect(inferQueryContext("Java 17 的密封类与 Java 21 的区别")).toEqual({
      language: "java",
      version: "17",
    });
    expect(inferQueryContext("Python 3.12 新特性", { version: "3.11" })).toEqual({
      language: "python",
      version: "3.11",
    });
    expect(inferQueryContext("普通问题")).toEqual({});
  });

  it("merges applicability fields and detects missing labels", () => {
    expect(isApplicabilityMissing(undefined)).toBe(true);
    expect(isApplicabilityMissing({})).toBe(true);
    expect(isApplicabilityMissing({ language: "java" })).toBe(false);
    expect(
      mergeApplicabilityFields(
        { validUntil: "2027-01-01" },
        { appliesTo: { language: "java" }, validFrom: "2026-01-01", supersededBy: "x" },
      ),
    ).toEqual({
      appliesTo: { language: "java" },
      validFrom: "2026-01-01",
      validUntil: "2027-01-01",
      supersededBy: "x",
    });
    expect(mergeApplicabilityFields({}, {})).toEqual({});
  });
});
