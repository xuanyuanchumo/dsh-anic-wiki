// @vitest-environment node
/**
 * 知识库分类计数/流转汇总与筛选回归（v0.14.0）：
 * classification 统计全量分类、flow 汇总入库/编译/提案计数、分类筛选独立分页且不影响计数。
 */
import { describe, expect, it } from "vite-plus/test";
import { getKnowledgeBaseDetail } from "../../src/host/console-kb";
import { makeDeps, expectConsoleError } from "./kb-study-harness";

describe("knowledge base classification and flow summary", () => {
  it("returns full classification/flow counts and filters pages/documents independently", async () => {
    const { kbDeps } = makeDeps();
    const withStats = {
      ...kbDeps,
      proposalStats: async () => ({ pending: 2, total: 5 }),
    };
    const detail = await getKnowledgeBaseDetail(withStats, "general", 5, 2, 2);
    expect(detail.classification?.pagesByType.concept).toBe(23);
    expect(detail.classification?.documentsBySourceType.offline).toBe(12);
    expect(detail.classification?.documentsBySourceType.file).toBe(11);
    expect(detail.flow).toEqual({
      documents: 23,
      chunks: 161,
      pages: 23,
      pendingProposals: 2,
      totalProposals: 5,
    });

    const filtered = await getKnowledgeBaseDetail(withStats, "general", 5, 1, 1, {
      pageType: "concept",
      documentSourceType: "offline",
    });
    expect(filtered.pagination?.pages.total).toBe(23);
    expect(filtered.pagination?.documents.total).toBe(12);
    expect(filtered.documents).toHaveLength(5);
    expect(filtered.documents.every((d) => d.sourceType === "offline")).toBe(true);
    // 筛选不改变全量分类计数与流转汇总。
    expect(filtered.classification).toEqual(detail.classification);
    expect(filtered.flow).toEqual(detail.flow);

    const none = await getKnowledgeBaseDetail(withStats, "general", 5, 1, 1, {
      pageType: "skill",
    });
    expect(none.pages).toHaveLength(0);
    expect(none.pagination?.pages.total).toBe(0);
    expect(none.pagination?.documents.total).toBe(23);
  });

  it("degrades proposal stats to zero and keeps unknown kb errors", async () => {
    const { kbDeps } = makeDeps();
    const failed = await getKnowledgeBaseDetail(
      { ...kbDeps, proposalStats: async () => Promise.reject(new Error("boom")) },
      "project",
      20,
    );
    expect(failed.flow).toMatchObject({ pendingProposals: 0, totalProposals: 0 });
    await expectConsoleError(() => getKnowledgeBaseDetail(kbDeps, "nope", 20), "unknown_kb", 400);
  });
});
