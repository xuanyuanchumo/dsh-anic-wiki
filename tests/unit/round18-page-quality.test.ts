/**
 * 第十八轮（v0.17.0）FR-90 单页质量诊断：四维得分与健康质量报告同源、薄弱维度与修复建议、
 * 归档/被取代页排除、DTO 守卫与 Host 适配 fail-soft。
 */
import { describe, expect, it } from "vite-plus/test";
import type { PageRecord } from "../../src/contracts/ports";
import { buildKnowledgeQualityReport } from "../../src/engines/quality";
import { buildPageQualityDiagnosis } from "../../src/engines/quality-diagnosis";
import { isPageQualityDto } from "../../src/shared/page-quality-guard";
import { isKnowledgeBasePageDetailDto } from "../../src/shared/console-guards";
import { loadPageQuality } from "../../src/host/console-page-quality";
import type { ConsoleKbDeps } from "../../src/host/console-kb-context";

const NOW = "2027-01-02T00:00:00.000Z";

function makePage(overrides: Partial<PageRecord> = {}): PageRecord {
  return {
    pageId: "quality-page",
    kbId: "general",
    title: "质量页面",
    type: "concept",
    aliases: [],
    tags: ["质量"],
    summary: "质量诊断说明",
    body: "## Key Facts\n\n- 事实一\n\n## Related Pages\n\n- [[peer-page]]\n\n## Related Sources\n\n- doc\n",
    sources: ["aaaaaaaaaaaaaaaa#0", "bbbbbbbbbbbbbbbb#1"],
    updated: "2027-01-01T00:00:00.000Z",
    contentHash: "a".repeat(64),
    sha256: "b".repeat(64),
    ...overrides,
  };
}

describe("round 18 page quality diagnosis", () => {
  it("matches the health quality report score/grade/weak for the same page", () => {
    const target = makePage();
    const peer = makePage({
      pageId: "peer-page",
      body: "## Key Facts\n\n- 返回 [[quality-page]]\n",
    });
    const pages = [target, peer];
    const report = buildKnowledgeQualityReport(pages, NOW);
    const item = report.lowQuality.find((p) => p.pageId === "quality-page");
    const diagnosis = buildPageQualityDiagnosis(target, pages, NOW);
    expect(diagnosis).not.toBeNull();
    if (!diagnosis) return;
    const full = buildKnowledgeQualityReport(
      [makePage({ pageId: "only-good", sources: ["a".repeat(16) + "#0", "b".repeat(16) + "#1"] })],
      NOW,
    );
    expect(full.pages).toBe(1);
    const dimsSum = diagnosis.dimensions.reduce((sum, d) => sum + d.score, 0);
    expect(dimsSum).toBe(diagnosis.score);
    expect(diagnosis.dimensions.map((d) => d.key)).toEqual([
      "completeness",
      "traceability",
      "freshness",
      "connectivity",
    ]);
    expect(diagnosis.weak).toEqual(
      diagnosis.dimensions.filter((d) => d.score / d.max < 0.6).map((d) => d.key),
    );
    if (item) {
      expect(diagnosis.score).toBe(item.score);
      expect(diagnosis.grade).toBe(item.grade);
      expect(diagnosis.weak).toEqual(item.weak);
    }
    // 双向链接 + 完整章节 + 双来源 + 新鲜更新 → 四维均衡无建议
    expect(diagnosis.score).toBe(95);
    expect(diagnosis.weak).toEqual([]);
    expect(diagnosis.hints).toEqual([]);
    expect(isPageQualityDto(diagnosis)).toBe(true);
  });

  it("emits deterministic remediation hints for weak dimensions (concept page)", () => {
    const weak = makePage({
      summary: "",
      body: "只有一句没有章节的话。",
      sources: [],
      updated: "2025-01-01T00:00:00.000Z",
    });
    const d1 = buildPageQualityDiagnosis(weak, [weak], NOW);
    const d2 = buildPageQualityDiagnosis(weak, [weak], NOW);
    expect(d1).toEqual(d2);
    expect(d1).not.toBeNull();
    if (!d1) return;
    const codes = d1.hints.map((h) => h.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        "missing_summary",
        "missing_sections",
        "no_trace",
        "stale_year",
        "no_outlinks",
        "no_inlinks",
      ]),
    );
    expect(d1.hints.length).toBeLessThanOrEqual(8);
    expect(d1.weak).toEqual(
      expect.arrayContaining(["completeness", "traceability", "freshness", "connectivity"]),
    );
    expect(d1.grade).toBe("D");
  });

  it("diagnoses skill pages (Procedure/Verification/applicability) and stale/single-trace variants", () => {
    const skill = makePage({
      pageId: "skill-page",
      type: "skill",
      summary: "技能",
      body: "## Key Facts\n\n- 事实\n",
      sources: ["aaaaaaaaaaaaaaaa#0"],
      updated: "2026-10-01T00:00:00.000Z",
    });
    const d = buildPageQualityDiagnosis(skill, [skill], NOW);
    expect(d).not.toBeNull();
    if (!d) return;
    const codes = d.hints.map((h) => h.code);
    expect(codes).toContain("missing_skill_sections");
    expect(codes).toContain("missing_applicability");
    expect(codes).toContain("single_trace");
    expect(codes).toContain("stale_90");
    const improved = makePage({
      ...skill,
      appliesTo: { environment: "browser" },
      body: "## Key Facts\n\n- 事实\n\n## Related Pages\n\n- 无\n\n## Related Sources\n\n- 来源\n\n## Procedure\n\n1. 步骤\n\n## Verification\n\n- 校验\n",
      sources: ["aaaaaaaaaaaaaaaa#0", "bbbbbbbbbbbbbbbb#1"],
      updated: "2027-01-01T00:00:00.000Z",
    });
    const d2 = buildPageQualityDiagnosis(improved, [improved], NOW);
    expect(d2).not.toBeNull();
    if (d2) {
      expect(d2.score).toBeGreaterThan(d.score);
      expect(d2.hints.map((h) => h.code)).not.toContain("missing_skill_sections");
      expect(d2.hints.map((h) => h.code)).not.toContain("missing_applicability");
    }
  });

  it("returns null for archived, superseded or missing-target pages", () => {
    const page = makePage();
    expect(buildPageQualityDiagnosis(makePage({ archived: true }), [page], NOW)).toBeNull();
    expect(
      buildPageQualityDiagnosis(makePage({ supersededBy: "peer-page" }), [page], NOW),
    ).toBeNull();
    expect(buildPageQualityDiagnosis(page, [], NOW)).toBeNull();
    const expired = buildPageQualityDiagnosis(
      makePage({ validUntil: "2026-01-01T00:00:00.000Z" }),
      [makePage({ validUntil: "2026-01-01T00:00:00.000Z" })],
      NOW,
    );
    expect(expired?.hints.map((h) => h.code)).toContain("expired");
  });

  it("validates quality DTO strictly and attaches it to page detail guard", () => {
    const diag = buildPageQualityDiagnosis(makePage(), [makePage()], NOW)!;
    expect(isPageQualityDto(diag)).toBe(true);
    expect(isPageQualityDto({ ...diag, score: 101 })).toBe(false);
    expect(isPageQualityDto({ ...diag, grade: "E" })).toBe(false);
    expect(isPageQualityDto({ ...diag, dimensions: diag.dimensions.slice(0, 3) })).toBe(false);
    expect(
      isPageQualityDto({
        ...diag,
        hints: Array.from(
          { length: 9 },
          () => diag.hints[0] ?? { dimension: "freshness", code: "x", text: "y" },
        ),
      }),
    ).toBe(false);
    expect(isPageQualityDto({ ...diag, weak: ["unknown"] })).toBe(false);
    const detail = {
      kbId: "general",
      pageId: "quality-page",
      title: "质量页面",
      type: "concept",
      summary: "",
      tags: [],
      aliases: [],
      updated: NOW,
      sources: [],
      body: "",
      bodyTruncated: false,
      degraded: [],
    };
    expect(isKnowledgeBasePageDetailDto({ ...detail, quality: diag })).toBe(true);
    expect(isKnowledgeBasePageDetailDto({ ...detail, quality: { bad: true } })).toBe(false);
  });

  it("loadPageQuality is fail-soft on listPages failure and skips archived pages", async () => {
    const page = makePage();
    const depsWith = (listPages: () => Promise<unknown[]>): ConsoleKbDeps =>
      ({ wiki: { kind: "fake", listPages } }) as unknown as ConsoleKbDeps;
    const ok = await loadPageQuality(
      depsWith(async () => [page]),
      "general",
      page as unknown as Record<string, unknown>,
    );
    expect(ok?.dimensions).toHaveLength(4);
    const failed = await loadPageQuality(
      depsWith(async () => {
        throw new Error("boom");
      }),
      "general",
      page as unknown as Record<string, unknown>,
    );
    expect(failed).toBeUndefined();
    const archivedPage = makePage({ archived: true });
    const archived = await loadPageQuality(
      depsWith(async () => [archivedPage]),
      "general",
      archivedPage as unknown as Record<string, unknown>,
    );
    expect(archived).toBeUndefined();
  });
});
