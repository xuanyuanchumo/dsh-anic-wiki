/**
 * Wiki 健康巡检纯函数测试：版本变体/重复主题冲突候选、适用性标签缺失、过期与长期未更新候选。
 */
import { describe, expect, it } from "vite-plus/test";
import {
  buildHealthReport,
  collectBaselineAffectedPages,
  normalizeTopicLabel,
} from "../../src/engines/health";
import type { PageRecord } from "../../src/contracts/ports";

function page(overrides: Partial<PageRecord> & { pageId: string }): PageRecord {
  return {
    title: overrides.pageId,
    type: "concept",
    aliases: [],
    tags: [],
    summary: "摘要",
    body: "正文",
    sources: [],
    updated: "2026-12-01T00:00:00.000Z",
    contentHash: "h",
    sha256: "s",
    ...overrides,
  };
}

const NOW = "2026-12-20T00:00:00.000Z";

describe("buildHealthReport", () => {
  it("normalizes topic labels", () => {
    expect(normalizeTopicLabel(" Spring-Boot_Guide ")).toBe("spring boot guide");
    expect(normalizeTopicLabel("召回，预算。")).toBe("召回预算");
  });

  it("classifies version variants vs duplicate topics within the same KB only", () => {
    const pages: PageRecord[] = [
      page({
        pageId: "java17",
        kbId: "general",
        title: "Java 密封类",
        type: "concept",
        appliesTo: { language: "java", versionRange: ">=17 <21" },
      }),
      page({
        pageId: "java21",
        kbId: "general",
        title: "Java 密封类",
        type: "concept",
        appliesTo: { language: "java", versionRange: ">=21" },
      }),
      page({
        pageId: "dup-a",
        kbId: "custom-x",
        title: "构建配置",
        type: "concept",
      }),
      page({
        pageId: "dup-b",
        kbId: "custom-x",
        title: "构建配置",
        type: "concept",
        aliases: ["build config"],
      }),
      page({
        pageId: "other-kb",
        kbId: "project",
        title: "构建配置",
        type: "project",
      }),
    ];
    const report = buildHealthReport(pages, NOW);
    expect(report.conflictCandidates).toHaveLength(2);
    const general = report.conflictCandidates.find((c) => c.kbId === "general");
    expect(general).toMatchObject({
      kbId: "general",
      pageIds: ["java17", "java21"],
      kind: "version_variant",
    });
    expect(report.conflictCandidates.find((c) => c.kbId === "custom-x")).toMatchObject({
      kbId: "custom-x",
      pageIds: ["dup-a", "dup-b"],
      kind: "duplicate_topic",
    });
    expect(report.conflictCandidates.every((c) => c.detail.includes("人工"))).toBe(true);
  });

  it("keeps (i, j) ordering and the 10-pair cap when topics overlap across labels", () => {
    const pages: PageRecord[] = [
      page({ pageId: "a-1", kbId: "general", title: "Topic A", aliases: ["Shared Alias"] }),
      page({ pageId: "a-2", kbId: "general", title: "Other", aliases: ["topic a"] }),
      page({ pageId: "b-1", kbId: "general", title: "Topic B", aliases: ["shared alias"] }),
      page({ pageId: "b-2", kbId: "general", title: "topic b" }),
      page({ pageId: "c-1", kbId: "general", title: "Topic C" }),
      page({ pageId: "c-2", kbId: "general", title: "topic c" }),
      page({ pageId: "x-1", kbId: "general", title: "Extra", aliases: ["shared alias"] }),
    ];
    const report = buildHealthReport(pages, NOW);
    expect(report.conflictCandidates.map((c) => c.pageIds)).toEqual([
      ["a-1", "a-2"],
      ["a-1", "b-1"],
      ["a-1", "x-1"],
      ["b-1", "b-2"],
      ["b-1", "x-1"],
      ["c-1", "c-2"],
    ]);

    const crowded: PageRecord[] = Array.from({ length: 30 }, (_, i) =>
      page({ pageId: `dup-${String(i).padStart(2, "0")}`, kbId: "general", title: "Same" }),
    );
    const capped = buildHealthReport(crowded, NOW);
    expect(capped.conflictCandidates).toHaveLength(10);
    expect(capped.conflictCandidates[0]?.pageIds).toEqual(["dup-00", "dup-01"]);
    expect(capped.conflictCandidates[9]?.pageIds).toEqual(["dup-00", "dup-10"]);
  });

  it("ignores superseded pages and caps candidate lists", () => {
    const pages: PageRecord[] = [
      page({ pageId: "old", kbId: "general", title: "Same", supersededBy: "new" }),
      page({ pageId: "new", kbId: "general", title: "Same" }),
      page({
        pageId: "exp-1",
        kbId: "experience",
        type: "concept",
        updated: "2026-01-01T00:00:00.000Z",
      }),
      page({ pageId: "proj-1", kbId: "project", type: "project" }),
      page({ pageId: "daily", kbId: "general", type: "daily" }),
    ];
    const report = buildHealthReport(pages, NOW);
    expect(report.conflictCandidates).toEqual([]);
    const missingKeys = report.missingApplicability.map((m) => `${m.kbId}/${m.pageId}`);
    expect(missingKeys).toContain("experience/exp-1");
    expect(missingKeys).toContain("project/proj-1");
    expect(missingKeys).not.toContain("general/daily");
    const stale = report.staleCandidates;
    expect(stale.some((s) => s.pageId === "exp-1" && s.reason === "inactive_long")).toBe(true);
    expect(report.summary).toEqual({
      conflicts: report.conflictCandidates.length,
      missingApplicability: report.missingApplicability.length,
      stale: report.staleCandidates.length,
    });
  });

  it("reports workspace baseline drift and affected pages without changing summary shape", () => {
    const docId = "a1b2c3d4e5f6a7b8";
    const pages: PageRecord[] = [
      page({ pageId: "proj-b", kbId: "project", sources: [`${docId}#1@h2`, `${docId}#2@h3`] }),
      page({ pageId: "proj-a", kbId: "project", sources: [`${docId}#0@h1`] }),
      page({
        pageId: "proj-old",
        kbId: "project",
        sources: [`${docId}#0@h1`],
        supersededBy: "proj-a",
      }),
      page({ pageId: "other", kbId: "general", sources: ["deadbeefdeadbeef#0@h"] }),
    ];
    expect(buildHealthReport(pages, NOW).baselineDrift).toBeUndefined();
    expect(collectBaselineAffectedPages(pages, docId, 1)).toEqual(["proj-a"]);

    const unchanged = buildHealthReport(pages, NOW, {
      docId,
      workspaceName: "demo",
      currentWorkspaceHash: "hash-new",
      indexedWorkspaceHash: "hash-new",
    });
    expect(unchanged.baselineDrift).toMatchObject({
      state: "unchanged",
      workspaceName: "demo",
      indexedWorkspaceHash: "hash-new",
      affectedPageIds: [],
    });

    const changed = buildHealthReport(pages, NOW, {
      docId,
      workspaceName: "demo",
      currentWorkspaceHash: "hash-new",
      indexedWorkspaceHash: "hash-old",
    });
    expect(changed.baselineDrift).toMatchObject({
      state: "changed",
      docId,
      currentWorkspaceHash: "hash-new",
      indexedWorkspaceHash: "hash-old",
      affectedPageIds: ["proj-a", "proj-b"],
    });
    expect(changed.baselineDrift?.detail).toContain("awiki_compile");
    expect(Object.keys(changed.summary)).toEqual(["conflicts", "missingApplicability", "stale"]);

    const notImported = buildHealthReport(pages, NOW, { docId, currentWorkspaceHash: "hash-new" });
    expect(notImported.baselineDrift).toMatchObject({
      state: "not_imported",
      affectedPageIds: [],
    });
    expect(notImported.baselineDrift?.indexedWorkspaceHash).toBeUndefined();
  });

  it("flags validUntil expired candidates before long-inactive ones", () => {
    const report = buildHealthReport(
      [
        page({
          pageId: "expired",
          kbId: "experience",
          updated: "2026-12-19T00:00:00.000Z",
          validUntil: "2026-12-20T00:00:00.000Z",
          appliesTo: { language: "java" },
        }),
      ],
      NOW,
    );
    expect(report.staleCandidates).toEqual([
      expect.objectContaining({
        kbId: "experience",
        pageId: "expired",
        reason: "valid_until_expired",
      }),
    ]);
    expect(report.missingApplicability).toEqual([]);
  });
});
