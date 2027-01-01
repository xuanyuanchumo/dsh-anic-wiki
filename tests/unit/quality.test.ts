/**
 * 知识质量四维评分单测（FR-81）：完整性/可追溯性/时效性/连通性、等级、低质量排序与限额。
 */
import { describe, expect, it } from "vite-plus/test";
import type { PageRecord } from "../../src/contracts/ports";
import { buildHealthReport } from "../../src/engines/health";
import {
  buildKnowledgeQualityReport,
  MAX_LOW_QUALITY_ITEMS,
  QUALITY_LOW_THRESHOLD,
} from "../../src/engines/quality";
import { isHealthOverviewDto } from "../../src/shared/health-guards";

const NOW = "2027-01-01T00:00:00.000Z";
const S1 = "a1b2c3d4e5f6a7b8#0@0011223344556677";
const S2 = "b1b2c3d4e5f6a7b8#1@1122334455667788";

function page(overrides: Partial<PageRecord> & { pageId: string }): PageRecord {
  return {
    title: `标题 ${overrides.pageId}`,
    type: "concept",
    aliases: [],
    tags: [],
    summary: "摘要",
    body: "## Key Facts\n- 事实一\n\n## Related Pages\n- [[other]]\n\n## Related Sources\n- 来源一",
    sources: [S1, S2],
    updated: "2026-12-20T00:00:00.000Z",
    contentHash: "h",
    sha256: "s",
    ...overrides,
  };
}

describe("buildKnowledgeQualityReport", () => {
  it("scores a complete, traceable, fresh and connected page at 100 (A)", () => {
    const report = buildKnowledgeQualityReport(
      [
        page({
          pageId: "skill-a",
          type: "skill",
          kbId: "general",
          appliesTo: { language: "typescript" },
          body: "## Key Facts\n- 事实一\n\n## Procedure\n- 执行步骤\n\n## Verification\n- 验证结果\n\n## Related Pages\n- [[other]]\n- [[third]]\n\n## Related Sources\n- 来源",
        }),
        page({
          pageId: "other",
          kbId: "general",
          body: "## Key Facts\n- 另一页\n\n## Related Pages\n- [[skill-a]]\n- [[third]]\n\n## Related Sources\n- 来源",
        }),
        page({
          pageId: "third",
          kbId: "general",
          body: "## Key Facts\n- 第三页\n\n## Related Pages\n- [[skill-a]]\n- [[other]]\n\n## Related Sources\n- 来源",
        }),
      ],
      NOW,
    );
    expect(report.pages).toBe(3);
    expect(report.averageScore).toBe(100);
    expect(report.grade).toBe("A");
    expect(report.gradeCounts).toEqual({ A: 3, B: 0, C: 0, D: 0 });
    expect(report.dimensionAverages).toEqual({
      completeness: 40,
      traceability: 25,
      freshness: 20,
      connectivity: 15,
    });
    expect(report.lowQualityCount).toBe(0);
    expect(report.lowQuality).toEqual([]);
  });

  it("does not treat placeholder sections as substantive and ignores invalid/duplicate refs", () => {
    const report = buildKnowledgeQualityReport(
      [
        page({
          pageId: "empty",
          kbId: "general",
          title: "只有标题",
          summary: "",
          body: "## Key Facts\n- （待补充）\n\n## Related Pages\n- （无）\n\n## Related Sources\n- (待补充)",
          sources: ["not-a-ref", "deadbeefdeadbeef#0@zz", "session:0011223344556677"],
          updated: "2024-01-01T00:00:00.000Z",
        }),
      ],
      NOW,
    );
    const item = report.lowQuality[0];
    expect(item).toBeDefined();
    expect(item?.score).toBe(37);
    expect(item?.grade).toBe("D");
    expect(item?.weak).toEqual(["completeness", "freshness", "connectivity"]);
    expect(report.pages).toBe(1);
    expect(report.averageScore).toBe(37);
    expect(report.grade).toBe("D");
    expect(report.lowQualityCount).toBe(1);
  });

  it("handles freshness buckets and expired validUntil", () => {
    const fresh = page({ pageId: "fresh", updated: "2026-12-01T00:00:00.000Z" });
    const old = page({
      pageId: "old",
      updated: "2025-06-01T00:00:00.000Z",
      validUntil: "2026-12-31T00:00:00.000Z",
      summary: "",
      sources: [],
    });
    const report = buildKnowledgeQualityReport([fresh, old], NOW);
    expect(report.dimensionAverages.freshness).toBe(10);
    const oldItem = report.lowQuality.find((it) => it.pageId === "old");
    expect(oldItem?.weak).toContain("freshness");
  });

  it("uses title/summary/body length for daily and query pages instead of required sections", () => {
    const report = buildKnowledgeQualityReport(
      [
        page({
          pageId: "daily-1",
          type: "daily",
          body: "短正文",
          sources: [],
        }),
        page({
          pageId: "query-1",
          type: "query",
          body: "这是一段足够长的查询记录正文，用于验证每日与查询页面不要求固定章节，按标题、摘要和正文长度计分。".repeat(
            5,
          ),
          sources: [],
        }),
      ],
      NOW,
    );
    expect(report.dimensionAverages.completeness).toBe(30);
  });

  it("filters superseded pages, sorts low-quality deterministically and caps the list", () => {
    const pages: PageRecord[] = [
      page({ pageId: "superseded", kbId: "general", title: "旧", supersededBy: "kept" }),
      page({ pageId: "kept", kbId: "general", title: "保留" }),
    ];
    for (let i = 0; i < 25; i += 1) {
      const id = `low-${String(i).padStart(2, "0")}`;
      pages.push(
        page({
          pageId: id,
          kbId: "experience",
          title: `低质量 ${i}`,
          summary: "",
          body: "## Key Facts\n- （待补充）\n\n## Related Pages\n- （无）\n\n## Related Sources\n- （无）",
          sources: [],
          updated: "2024-01-01T00:00:00.000Z",
        }),
      );
    }
    const report = buildKnowledgeQualityReport(pages, NOW);
    expect(report.pages).toBe(26);
    expect(report.lowQualityCount).toBe(25);
    expect(report.lowQuality).toHaveLength(MAX_LOW_QUALITY_ITEMS);
    expect(report.lowQuality[0]?.pageId).toBe("low-00");
    expect(report.lowQuality[1]?.pageId).toBe("low-01");
    expect(report.lowQuality.every((it) => it.score < QUALITY_LOW_THRESHOLD)).toBe(true);
  });

  it("returns grade none for empty input and remains defensive against partial records", () => {
    const empty = buildKnowledgeQualityReport([], NOW);
    expect(empty).toMatchObject({
      pages: 0,
      averageScore: 0,
      grade: "none",
      lowQualityCount: 0,
      lowQuality: [],
    });
    expect(empty.dimensionAverages).toEqual({
      completeness: 0,
      traceability: 0,
      freshness: 0,
      connectivity: 0,
    });
    const partial = buildKnowledgeQualityReport(
      [
        {
          pageId: "p",
          type: "concept",
          title: "T",
          summary: "",
          updated: "2027-01-01T00:00:00Z",
        } as never,
      ],
      NOW,
    );
    expect(partial.pages).toBe(1);
    expect(partial.averageScore).toBeLessThan(60);
  });

  it("is surfaced through buildHealthReport without changing summary keys and guarded by DTO guard", () => {
    const health = buildHealthReport([page({ pageId: "p1", kbId: "general" })], NOW);
    expect(Object.keys(health.summary)).toEqual(["conflicts", "missingApplicability", "stale"]);
    expect(health.quality.pages).toBe(1);
    expect(health.quality.grade).toBe("A");
    const base = {
      kb: "general",
      generatedAt: NOW,
      summary: { conflicts: 0, missingApplicability: 0, stale: 0 },
      conflictCandidates: [],
      missingApplicability: [],
      staleCandidates: [],
      baselineDrift: null,
      degraded: [],
    };
    expect(isHealthOverviewDto(base)).toBe(true);
    expect(isHealthOverviewDto({ ...base, quality: health.quality })).toBe(true);
    expect(
      isHealthOverviewDto({
        ...base,
        quality: { ...health.quality, grade: "Z" },
      }),
    ).toBe(false);
    expect(
      isHealthOverviewDto({
        ...base,
        quality: {
          ...health.quality,
          lowQuality: [
            {
              kbId: "general",
              pageId: "p1",
              title: "P1",
              type: "bogus",
              score: 10,
              grade: "D",
              weak: ["completeness"],
            },
          ],
        },
      }),
    ).toBe(false);
  });
});
