/**
 * 第十七轮（v0.16.0）FR-88 知识页面生命周期：归档/恢复/更新的数据模型、frontmatter、检索资格、
 * 质量/健康统计过滤与提案记录校验。
 */
import { describe, expect, it } from "vite-plus/test";
import type { PageRecord, PagePatch, ProposalRecord } from "../../src/contracts/ports";
import { evaluateEligibility, mergeApplicabilityFields } from "../../src/shared/applicability";
import {
  buildPageFromFiles,
  pageToMarkdown,
  unknownFrontmatter,
} from "../../src/adapters/vault-page-format";
import { parseProposalRecord, proposalKbId } from "../../src/shared/proposal-record";
import { parseFrontmatter } from "../../src/core/frontmatter";
import { validatePageFrontmatter, validatePageDraft } from "../../src/engines/compiler-validation";
import { searchWikiPages } from "../../src/engines/wiki-search";
import { buildKnowledgeQualityReport } from "../../src/engines/quality";
import { buildHealthReport } from "../../src/engines/health";
import { projectPageDetail } from "../../src/host/console-page";
import { isKnowledgeBasePageDetailDto } from "../../src/shared/console-guards";

function makePage(overrides: Partial<PageRecord> = {}): PageRecord {
  const now = "2026-12-20T00:00:00.000Z";
  return {
    pageId: "budget-page",
    kbId: "general",
    title: "召回预算",
    type: "concept",
    aliases: ["预算别名"],
    tags: ["预算"],
    summary: "召回预算说明",
    body: "## Key Facts\n\n- 召回预算 1200 token\n\n## Related Pages\n\n- （无）\n\n## Related Sources\n\n- （无）\n",
    sources: ["aaaaaaaaaaaaaaaa#0"],
    updated: now,
    contentHash: "a".repeat(64),
    sha256: "b".repeat(64),
    ...overrides,
  };
}

describe("round 17 lifecycle data model", () => {
  it("treats archived pages as ineligible and merges archived tri-state", () => {
    expect(evaluateEligibility({ archived: true }, undefined, "2027-01-02T00:00:00.000Z")).toEqual({
      eligible: false,
      reason: "archived",
    });
    expect(
      evaluateEligibility({ archived: false }, undefined, "2027-01-02T00:00:00.000Z").eligible,
    ).toBe(true);
    const current = { archived: true as const };
    expect(mergeApplicabilityFields({}, current)).toEqual({ archived: true });
    expect(mergeApplicabilityFields({ archived: false }, current)).toEqual({});
    expect(mergeApplicabilityFields({ archived: true }, {})).toEqual({ archived: true });
  });

  it("round-trips archived frontmatter and keeps it out of unknown extras", () => {
    const page = makePage({ archived: true });
    const md = pageToMarkdown(page, page.body);
    expect(md).toContain("archived: true");
    const parsed = parseFrontmatter(md);
    expect(parsed.data.archived).toBe(true);
    const built = buildPageFromFiles(page.pageId, md);
    expect(built.archived).toBe(true);
    expect(unknownFrontmatter(md)).toEqual({});
    const active = buildPageFromFiles(page.pageId, pageToMarkdown(makePage(), page.body));
    expect(active.archived).toBeUndefined();
  });

  it("validates archived frontmatter type and draft eligibility", async () => {
    const page = makePage();
    const md = pageToMarkdown(page, page.body);
    const data = parseFrontmatter(md).data;
    expect(
      validatePageFrontmatter({
        data: { ...data, archived: true },
        pageId: page.pageId,
        body: page.body,
      }),
    ).toEqual([]);
    const bad = validatePageFrontmatter({
      data: { ...data, archived: "yes" },
      pageId: page.pageId,
      body: page.body,
    });
    expect(bad.some((i) => i.detail.includes("archived 必须为布尔值"))).toBe(true);
    const issues = await validatePageDraft({
      pageId: page.pageId,
      kbId: "general",
      title: page.title,
      type: page.type,
      summary: page.summary,
      body: page.body,
      sources: page.sources,
    });
    expect(issues).toEqual([]);
  });

  it("parses lifecycle proposal records with boolean archived patch only", () => {
    const patch: PagePatch = {
      operation: "update",
      kbId: "general",
      title: "召回预算",
      type: "concept",
      aliases: [],
      tags: [],
      summary: "归档",
      body: "## Key Facts\n\n- x\n",
      sources: [],
      archived: true,
    };
    const record: ProposalRecord = {
      proposalId: "p-lifecycle0001",
      kind: "page",
      targetPageId: "budget-page",
      baseSha256: "b".repeat(64),
      patch,
      sources: [],
      summary: "归档页面：召回预算",
      origin: "lifecycle",
      originRef: "lifecycle:archive:budget-page:abcdef0123456789",
      status: "pending",
      createdAt: "2027-01-02T00:00:00.000Z",
      expiresAt: "2027-01-09T00:00:00.000Z",
    };
    const ok = parseProposalRecord(record, record.proposalId);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.record.origin).toBe("lifecycle");
      expect(ok.record.patch.archived).toBe(true);
      expect(proposalKbId(ok.record)).toBe("general");
    }
    const badType = parseProposalRecord(
      { ...record, patch: { ...patch, archived: "true" } },
      record.proposalId,
    );
    expect(badType.ok).toBe(false);
    const badOrigin = parseProposalRecord(
      { ...record, origin: "unknown_origin" },
      record.proposalId,
    );
    expect(badOrigin.ok).toBe(false);
  });

  it("projects archived flag into read-only page detail DTO (and omits when active)", () => {
    const archived = projectPageDetail(
      { ...makePage({ archived: true }) },
      "general",
      "budget-page",
      [],
    );
    expect(archived.archived).toBe(true);
    expect(isKnowledgeBasePageDetailDto(archived)).toBe(true);
    const active = projectPageDetail({ ...makePage() }, "general", "budget-page", []);
    expect(active.archived).toBeUndefined();
    expect("archived" in active).toBe(false);
    expect(isKnowledgeBasePageDetailDto({ ...active, archived: "yes" })).toBe(false);
  });

  it("excludes archived pages from wiki search, quality and health stats", () => {
    const active = makePage({ pageId: "active-page", title: "预算 活跃", summary: "预算 活跃" });
    const archived = makePage({
      pageId: "archived-page",
      title: "预算 已归档",
      summary: "预算 已归档",
      archived: true,
    });
    const res = searchWikiPages({ query: "预算", pages: [active, archived], topK: 5 });
    expect(res.items.map((i) => i.pageId)).not.toContain("archived-page");
    expect(res.items.map((i) => i.pageId)).toContain("active-page");
    expect(res.ineligiblePageIds).toContain("archived-page");

    const nowIso = "2027-01-02T00:00:00.000Z";
    const quality = buildKnowledgeQualityReport([active, archived], nowIso);
    expect(quality.pages).toBe(1);
    expect(quality.lowQuality.map((q) => q.pageId)).not.toContain("archived-page");

    const health = buildHealthReport([active, archived], nowIso);
    expect(health.summary.conflicts).toBe(0);
    expect(health.quality.pages).toBe(1);
    expect(health.missingApplicability.map((m) => m.pageId)).not.toContain("archived-page");
    expect(health.staleCandidates.map((s) => s.pageId)).not.toContain("archived-page");
  });
});
