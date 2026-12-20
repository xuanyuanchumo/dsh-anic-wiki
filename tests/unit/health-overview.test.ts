/**
 * 健康巡检只读总览：按知识库范围投影、基线漂移脱敏、加载降级与基线探测容错。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import type { PageRecord } from "../../src/contracts/ports";
import { buildHealthOverview, loadHealthOverview } from "../../src/host/console-health";
import { probeWorkspaceBaseline } from "../../src/host/workspace-baseline-probe";

function page(over: Record<string, unknown>): PageRecord {
  return {
    pageId: "p",
    type: "concept",
    title: "t",
    summary: "",
    aliases: [],
    tags: [],
    updated: "2026-12-01T00:00:00Z",
    sources: [],
    ...over,
  } as unknown as PageRecord;
}

const PAGES: PageRecord[] = [
  page({
    pageId: "g1",
    kbId: "general",
    title: "Redis 缓存",
    aliases: ["redis"],
    appliesTo: { language: "node", versionRange: "20" },
  }),
  page({
    pageId: "g2",
    kbId: "general",
    title: "Redis 缓存",
    appliesTo: { language: "node", versionRange: "18" },
  }),
  page({
    pageId: "exp1",
    kbId: "experience",
    title: "Node 构建经验",
    validUntil: "2026-12-01T00:00:00Z",
  }),
  page({
    pageId: "proj1",
    kbId: "project",
    type: "project",
    title: "项目总览",
    appliesTo: { language: "node" },
    sources: ["ws-1#c1"],
  }),
];

const BASELINE = {
  docId: "ws-1",
  workspaceName: "dsh-anic-wiki",
  currentWorkspaceHash: "newhash-abcdef012345",
  indexedWorkspaceHash: "oldhash-abcdef012345",
};

const NOW = () => new Date("2026-12-20T00:00:00.000Z");

describe("buildHealthOverview", () => {
  it("projects health candidates, strips hashes and dedups degraded reasons", () => {
    const dto = buildHealthOverview({
      pages: PAGES,
      now: NOW,
      baseline: BASELINE,
      degraded: ["host:jobs", "host:jobs", "config:x"],
    });
    expect(dto.kb).toBe("all");
    expect(dto.generatedAt).toBe("2026-12-20T00:00:00.000Z");
    expect(dto.summary).toEqual({ conflicts: 1, missingApplicability: 1, stale: 1 });
    expect(dto.conflictCandidates[0]).toMatchObject({
      kbId: "general",
      pageIds: ["g1", "g2"],
      kind: "version_variant",
    });
    expect(dto.missingApplicability[0]).toMatchObject({
      kbId: "experience",
      pageId: "exp1",
      type: "concept",
    });
    expect(dto.staleCandidates[0]).toMatchObject({
      kbId: "experience",
      pageId: "exp1",
      reason: "valid_until_expired",
    });
    expect(dto.baselineDrift).toEqual({
      state: "changed",
      workspaceName: "dsh-anic-wiki",
      affectedPageIds: ["proj1"],
      detail: expect.stringContaining("仍引用旧基线"),
    });
    const json = JSON.stringify(dto);
    expect(json).not.toContain("newhash-abcdef012345");
    expect(json).not.toContain("oldhash-abcdef012345");
    expect(json).not.toContain("ws-1");
    expect(dto.degraded).toEqual(["host:jobs", "config:x"]);
  });

  it("scopes candidates and baseline affected pages by knowledge base", () => {
    const general = buildHealthOverview({
      pages: PAGES,
      kbId: "general",
      now: NOW,
      baseline: BASELINE,
    });
    expect(general.kb).toBe("general");
    expect(general.summary).toEqual({ conflicts: 1, missingApplicability: 0, stale: 0 });
    expect(general.missingApplicability).toEqual([]);
    expect(general.staleCandidates).toEqual([]);
    expect(general.baselineDrift).toMatchObject({ state: "changed", affectedPageIds: [] });

    const experience = buildHealthOverview({
      pages: PAGES,
      kbId: "experience",
      now: NOW,
      baseline: BASELINE,
    });
    expect(experience.summary).toEqual({ conflicts: 0, missingApplicability: 1, stale: 1 });
    expect(experience.conflictCandidates).toEqual([]);
  });

  it("clips oversized titles/details and handles bad clock safely", () => {
    const dto = buildHealthOverview({
      pages: [
        page({
          pageId: "p-long",
          kbId: "experience",
          title: `超长标题-${"甲".repeat(300)}-${"乙".repeat(300)}`,
        }),
      ],
      now: () => new Date("invalid"),
    });
    expect(dto.missingApplicability[0]!.title.length).toBeLessThanOrEqual(160);
    expect(dto.baselineDrift).toBeNull();
    expect(Number.isFinite(Date.parse(dto.generatedAt))).toBe(true);
  });
});

describe("loadHealthOverview", () => {
  it("ignores baseline probe failure but propagates page list failure", async () => {
    const listPages = vi.fn(async () => PAGES);
    const dto = await loadHealthOverview(
      {
        listPages,
        now: NOW,
        probeBaseline: async () => {
          throw new Error("scan failed");
        },
        degraded: () => ["host:jobs"],
      },
      "project",
    );
    expect(dto.kb).toBe("project");
    expect(dto.baselineDrift).toBeNull();
    expect(dto.summary.missingApplicability).toBe(0);
    expect(dto.degraded).toEqual(["host:jobs"]);

    await expect(
      loadHealthOverview({
        listPages: async () => {
          throw new Error("vault down");
        },
        now: NOW,
        degraded: () => [],
      }),
    ).rejects.toThrow("vault down");
  });
});

describe("probeWorkspaceBaseline", () => {
  it("merges importer baseline with indexed hash and fails soft", async () => {
    const importer = {
      peekWorkspaceBaseline: vi.fn(async () => ({
        docId: "ws-1",
        workspaceHash: "hash-new",
        sourceMeta: { workspaceName: "repo" },
      })),
    };
    const same = await probeWorkspaceBaseline(importer, {
      getDocument: async () => ({ sourceMeta: { workspaceHash: "hash-new" } }),
    });
    expect(same).toEqual({
      docId: "ws-1",
      workspaceName: "repo",
      currentWorkspaceHash: "hash-new",
      indexedWorkspaceHash: "hash-new",
    });
    const failingIndex = await probeWorkspaceBaseline(importer, {
      getDocument: async () => {
        throw new Error("index down");
      },
    });
    expect(failingIndex).toEqual({
      docId: "ws-1",
      workspaceName: "repo",
      currentWorkspaceHash: "hash-new",
    });
    const none = await probeWorkspaceBaseline(
      {
        peekWorkspaceBaseline: async () => {
          throw new Error("scan down");
        },
      },
      { getDocument: async () => undefined },
    );
    expect(none).toBeUndefined();
  });
});
