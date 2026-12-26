/**
 * 第八轮边界回归：片段窗口的 Unicode/长度不变量、时间衰减非法窗口、凭据脱敏补齐、
 * 预算非有限输入 fail-closed 与大候选集最小 token 扫描。
 */
import { describe, expect, it } from "vite-plus/test";
import { arbitrateBudget } from "../../src/core/budget";
import { redactSecrets } from "../../src/core/redact";
import { truncateHeadTail, truncateSafe } from "../../src/core/sanitize";
import { makeSnippet } from "../../src/core/snippet";
import { temporalScore } from "../../src/core/temporal";

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function assertSnippetInvariant(
  content: string,
  snippet: ReturnType<typeof makeSnippet>,
  maxChars: number,
): void {
  expect(snippet.text.length).toBeLessThanOrEqual(maxChars);
  expect(snippet.relStart).toBeGreaterThanOrEqual(0);
  expect(snippet.relEnd).toBeGreaterThanOrEqual(snippet.relStart);
  expect(snippet.relEnd).toBeLessThanOrEqual(content.length);
  const inner = content.slice(snippet.relStart, snippet.relEnd);
  const expected = `${snippet.relStart > 0 ? "…" : ""}${inner}${snippet.relEnd < content.length ? "…" : ""}`;
  expect(snippet.text).toBe(expected);
  expect(hasLoneSurrogate(snippet.text)).toBe(false);
  expect(hasLoneSurrogate(inner)).toBe(false);
}

describe("makeSnippet Unicode and budget invariants (round 8)", () => {
  it("keeps offsets in original UTF-16 units when lowercase expands a code point", () => {
    const content = `${"A".repeat(60)}İ${"B".repeat(30)}target${"C".repeat(100)}`;
    const sn = makeSnippet(content, ["target"], 80);
    expect(sn.text).toContain("target");
    expect(content.slice(sn.relStart, sn.relEnd)).toContain("target");
    assertSnippetInvariant(content, sn, 80);
  });

  it("does not advance the sentence boundary past the matched term", () => {
    const content = `${"a".repeat(47)}needle.${"b".repeat(100)}`;
    const sn = makeSnippet(content, ["needle"], 20);
    expect(sn.text).toContain("needle");
    assertSnippetInvariant(content, sn, 20);
  });

  it("matches case-insensitively and never splits surrogate pairs around emoji", () => {
    const content = `${"😀".repeat(50)}Needle${"🚀".repeat(50)}`;
    const sn = makeSnippet(content, ["needle"], 40);
    expect(sn.text).toContain("Needle");
    assertSnippetInvariant(content, sn, 40);
    const snBoth = makeSnippet(content, ["needle"], 8);
    expect(snBoth.text).toContain("Needle");
    assertSnippetInvariant(content, snBoth, 8);
    const fallback = makeSnippet(content, [], 40);
    assertSnippetInvariant(content, fallback, 40);
    const defaulted = makeSnippet(`${"x".repeat(500)}target${"y".repeat(500)}`, ["target"]);
    expect(defaulted.text).toContain("target");
    assertSnippetInvariant(`${"x".repeat(500)}target${"y".repeat(500)}`, defaulted, 400);
    // 命中紧贴块尾且块尾恰在代理对中间：窗口仍须完整包含命中词且不切半个 emoji。
    const tail = `${"😀".repeat(30)}target${"🚀".repeat(30)}`;
    for (let maxChars = 3; maxChars <= 24; maxChars += 1) {
      const s = makeSnippet(tail, ["target"], maxChars);
      assertSnippetInvariant(tail, s, maxChars);
      // 命中词 6 码元 + 前后省略号各 1 码元：预算 ≥8 时必须完整包含命中词。
      if (maxChars >= 8) expect(s.text).toContain("target");
    }
  });

  it("fails closed on non-positive/non-finite maxChars and stays bounded for tiny limits", () => {
    const content = "abcdefghij";
    for (const maxChars of [
      0,
      -1,
      -100,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      expect(makeSnippet(content, ["h"], maxChars)).toEqual({ text: "", relStart: 0, relEnd: 0 });
    }
    for (let maxChars = 1; maxChars <= 6; maxChars += 1) {
      for (const text of [content, "😀😀😀😀😀", "ab😀cd😀ef"]) {
        const sn = makeSnippet(text, ["h", "c", "e"], maxChars);
        assertSnippetInvariant(text, sn, maxChars);
      }
    }
    const hit = makeSnippet(content, ["h"], 3);
    expect(hit.text).toBe("…h…");
    expect(hit.relStart).toBe(7);
    expect(hit.relEnd).toBe(8);
  });
});

describe("temporalScore invalid window (round 8)", () => {
  it("returns zero for non-finite or non-positive windows and keeps valid decay", () => {
    const now = Date.parse("2026-12-17T00:00:00Z");
    const updated = "2026-12-16T00:00:00Z";
    for (const daysBack of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      0,
      -7,
    ]) {
      expect(temporalScore(updated, now, daysBack)).toBe(0);
    }
    expect(temporalScore(updated, now, 7)).toBeGreaterThan(0.9);
    expect(temporalScore("not-a-date", now, 7)).toBe(0);
  });
});

describe("redactSecrets GitHub token families (round 8)", () => {
  it("redacts ghu_/ghs_/ghr_ alongside existing rules without touching emails or paths", () => {
    const raw = [
      "ghu_abcdefghijklmnopqrstuvwxyz0123456789",
      "ghs_abcdefghijklmnopqrstuvwxyz0123456789",
      "ghr_abcdefghijklmnopqrstuvwxyz0123456789",
      "github_pat_" + "a".repeat(24),
      "联系 dev@example.com",
      "路径 C:\\Users\\alice\\notes.md 与 /home/zhang/doc.md",
    ].join("\n");
    const once = redactSecrets(raw);
    expect(once).not.toMatch(/gh[hrsu]_[A-Za-z0-9]{8,}/);
    expect(once).not.toContain("github_pat_");
    expect(once).toContain("[secret]");
    expect(once).toContain("dev@example.com");
    expect(once).toContain("C:\\Users\\alice\\notes.md");
    expect(once).toContain("/home/zhang/doc.md");
    expect(redactSecrets(once)).toBe(once);
  });
});

describe("budget arbitration invalid bounds and large candidate sets (round 8)", () => {
  it("fails closed when max or lane bounds are non-finite instead of admitting everything", () => {
    const evidence = [{ id: "e1", score: 0.9, tokens: 5000 }];
    for (const max of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const plan = arbitrateBudget({
        route: "both",
        evidence,
        wiki: [{ id: "w1", score: 0.5, tokens: 10 }],
        budget: { max, evidenceMax: 720, wikiMax: 480 },
      });
      expect(plan.inject).toBe(false);
      expect(plan.items).toEqual([]);
      expect(plan.reason).toBe("budget:too_small");
      expect(plan.droppedPlanes).toBe("both");
    }
    const badLane = arbitrateBudget({
      route: "both",
      evidence: [{ id: "e1", score: 0.9, tokens: 50 }],
      wiki: [{ id: "w1", score: 0.5, tokens: 10 }],
      budget: { max: 100, evidenceMax: Number.NaN, wikiMax: 100 },
    });
    expect(badLane.items.map((i) => i.id)).toEqual(["w1"]);
    expect(badLane.droppedPlanes).toBe("evidence");
  });

  it("handles a large candidate list without argument spread overflow", () => {
    const evidence = Array.from({ length: 150_000 }, (_, i) => ({
      id: `e-${String(i).padStart(6, "0")}`,
      score: 1,
      tokens: 5,
    }));
    const plan = arbitrateBudget({
      route: "evidence",
      evidence,
      wiki: [],
      budget: { max: 10, evidenceMax: 10, wikiMax: 10 },
    });
    expect(plan.items).toHaveLength(1);
    expect(plan.tokens.total).toBe(5);
    expect(plan.droppedIds.length).toBeLessThanOrEqual(20);
  });
});

describe("truncateSafe / truncateHeadTail invalid budgets (round 8)", () => {
  it("normalizes NaN/Infinity and never exceeds the requested budget", () => {
    expect(truncateSafe("abcdef", Number.NaN)).toBe("");
    expect(truncateSafe("abcdef", -1)).toBe("");
    expect(truncateSafe("abcdef", Number.POSITIVE_INFINITY)).toBe("abcdef");
    expect(truncateSafe("abcdef", 1, "...")).toHaveLength(1);
    expect(truncateSafe("abcdef", 2, "...")).toHaveLength(2);
    expect(truncateSafe("abcdef", 0.5, "…")).toBe("");
    expect(truncateSafe("😀😀", 2, "…")).toBe("…");
    expect(truncateSafe("abcdef", 1, "😀")).toBe("");
    expect(truncateSafe("abcdef", 2, "😀")).toBe("😀");
    expect(truncateSafe("abcdef", 3, "😀")).toBe("a😀");
    expect(hasLoneSurrogate(truncateSafe("abcdef", 1, "😀😀"))).toBe(false);
    expect(truncateHeadTail("abcdef", Number.NaN)).toBe("");
    expect(truncateHeadTail("abcdef", -2)).toBe("");
    expect(truncateHeadTail("abcdef", Number.POSITIVE_INFINITY)).toBe("abcdef");
    expect(truncateHeadTail("abcdefgh", 3)).toBe("abc");
  });
});
