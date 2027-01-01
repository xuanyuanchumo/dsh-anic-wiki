/**
 * 第十三轮知识调用链路单测：程序性查询意图、skill 类型、中文知识路径、检索加权与快照提示。
 */
import { describe, expect, it } from "vite-plus/test";
import type { PageRecord } from "../../src/contracts/ports";
import { DEFAULT_CONFIG } from "../../src/config";
import { isProceduralQuery } from "../../src/core/query-intent";
import { validatePageDraft } from "../../src/engines/compiler-validation";
import { searchWikiPages, SKILL_TYPE_BOOST } from "../../src/engines/wiki-search";
import { buildSnapshotText } from "../../src/host/session-text";
import { parseKnowledgePackManifest } from "../../src/knowledge/pack-manifest";
import { PAGE_TYPE_LABELS, PAGE_TYPES } from "../../src/shared/page-types";
import { createMemorySearchTool } from "../../src/tools/memory-search";

function page(overrides: Partial<PageRecord> & { pageId: string }): PageRecord {
  return {
    title: "Java 虚拟线程排查",
    type: "concept",
    aliases: [],
    tags: ["java"],
    summary: "Java 虚拟线程排查步骤",
    body: "## Key Facts\n- 如何排查 Java 虚拟线程问题：使用 jstack 与线程转储\n\n## Related Pages\n- 无\n\n## Related Sources\n- 无",
    sources: ["a1b2c3d4e5f6a7b8#0@0011223344556677"],
    updated: "2026-12-20T00:00:00.000Z",
    contentHash: "h",
    sha256: "s",
    kbId: "general",
    ...overrides,
  };
}

function validManifestEntry(entryPath: string) {
  return {
    path: entryPath,
    title: "中文知识",
    category: "engineering",
    sourceUrl: "https://example.com/guide",
    siteDomain: "example.com",
    capturedAt: "2027-01-01",
    sha256: "a".repeat(64),
    bytes: 100,
    kbId: "general",
  };
}

function validManifest(path = "docs/Java平台与运行机制.md") {
  return {
    schemaVersion: 1,
    id: "anic-wiki.starter",
    version: "1.2.0",
    title: "中文知识包",
    updated: "2027-01-01",
    entries: [validManifestEntry(path)],
    sources: ["https://example.com/guide"],
  };
}

describe("round 13 knowledge skill and quality chain", () => {
  it("declares skill in the shared page type source of truth and keeps labels aligned", () => {
    expect(PAGE_TYPES).toContain("skill");
    expect(PAGE_TYPES.indexOf("skill")).toBe(3);
    expect(PAGE_TYPES).toHaveLength(8);
    expect(PAGE_TYPE_LABELS.skill).toBe("技能");
    expect(Object.keys(PAGE_TYPE_LABELS).sort()).toEqual([...PAGE_TYPES].sort());
  });

  it("recognizes procedural queries in Chinese and English only", () => {
    expect(isProceduralQuery("如何排查 Java 虚拟线程卡顿")).toBe(true);
    expect(isProceduralQuery("How to configure DSH plugin")).toBe(true);
    expect(isProceduralQuery("最佳实践清单")).toBe(true);
    expect(isProceduralQuery("Redis 是什么")).toBe(false);
    expect(isProceduralQuery("")).toBe(false);
  });

  it("accepts skill drafts with Procedure/Verification and still enforces required sections", async () => {
    const draft = {
      pageId: "java-debug-skill",
      title: "Java 排查技能",
      type: "skill" as const,
      summary: "排查步骤",
      body: "## Key Facts\n- 步骤一\n\n## Procedure\n- 执行 jstack\n\n## Verification\n- 核对线程转储\n\n## Related Pages\n- （无）\n\n## Related Sources\n- a1b2c3d4e5f6a7b8#0@0011223344556677",
      sources: ["a1b2c3d4e5f6a7b8#0@0011223344556677"],
    };
    expect(await validatePageDraft(draft)).toEqual([]);
    const missingProcedure = await validatePageDraft({
      ...draft,
      body: "## Key Facts\n- 步骤一\n\n## Related Pages\n- （无）\n\n## Related Sources\n- a1b2c3d4e5f6a7b8#0@0011223344556677",
    });
    expect(missingProcedure.map((i) => i.detail).join("\n")).toContain("缺少必需章节 ## Procedure");
    expect(missingProcedure.map((i) => i.detail).join("\n")).toContain(
      "缺少必需章节 ## Verification",
    );
    const missing = await validatePageDraft({ ...draft, body: "## Key Facts\n- 只有事实" });
    expect(missing.map((i) => i.detail).join("\n")).toContain("缺少必需章节");
  });

  it("boosts skill pages for procedural queries and tags recall lines with [技能]", () => {
    const pages = [
      page({ pageId: "skill-debug", type: "skill" }),
      page({ pageId: "concept-debug", type: "concept" }),
    ];
    const procedural = searchWikiPages({
      query: "如何排查 Java 虚拟线程问题",
      pages,
      topK: 2,
      nowMs: Date.parse("2027-01-01T00:00:00.000Z"),
    });
    const skill = procedural.items.find((it) => it.pageId === "skill-debug");
    const concept = procedural.items.find((it) => it.pageId === "concept-debug");
    expect(skill && concept).toBeTruthy();
    expect(skill!.score).toBeGreaterThan(concept!.score);
    expect(skill!.score).toBeLessThanOrEqual(
      Math.ceil(concept!.score * SKILL_TYPE_BOOST * 1000) / 1000,
    );
    expect(procedural.lines.get("skill-debug")?.line).toContain("[技能]");
    expect(procedural.lines.get("concept-debug")?.line).not.toContain("[技能]");

    const factual = searchWikiPages({
      query: "Java 虚拟线程",
      pages,
      topK: 2,
      nowMs: Date.parse("2027-01-01T00:00:00.000Z"),
    });
    expect(factual.items).toHaveLength(2);
    expect(factual.items[0]?.score).toBeLessThanOrEqual(skill!.score);

    const nowMs = Date.parse("2027-01-01T00:00:00.000Z");
    const soloSkillProcedural = searchWikiPages({
      query: "如何排查 Java 虚拟线程问题",
      pages: [page({ pageId: "solo", type: "skill" })],
      topK: 1,
      nowMs,
    });
    const soloConceptProcedural = searchWikiPages({
      query: "如何排查 Java 虚拟线程问题",
      pages: [page({ pageId: "solo", type: "concept" })],
      topK: 1,
      nowMs,
    });
    expect(soloSkillProcedural.items[0]!.score).toBeGreaterThan(
      soloConceptProcedural.items[0]!.score,
    );
    const soloSkillFactual = searchWikiPages({
      query: "Java 虚拟线程",
      pages: [page({ pageId: "solo", type: "skill" })],
      topK: 1,
      nowMs,
    });
    const soloConceptFactual = searchWikiPages({
      query: "Java 虚拟线程",
      pages: [page({ pageId: "solo", type: "concept" })],
      topK: 1,
      nowMs,
    });
    expect(soloSkillFactual.items[0]!.score).toBe(soloConceptFactual.items[0]!.score);
  });

  it("filters awiki_memory_search by type and rejects unknown types", async () => {
    const pages = [
      page({ pageId: "skill-debug", type: "skill" }),
      page({ pageId: "concept-debug" }),
    ];
    const tool = createMemorySearchTool({
      config: DEFAULT_CONFIG,
      now: () => new Date("2027-01-01T00:00:00.000Z"),
      wiki: { listPages: async () => pages },
      recall: {
        searchEvidence: async () => ({ dto: { items: [], degradedReasons: [] } }),
        searchWiki: async (query: string, opts: Record<string, unknown>) =>
          searchWikiPages({
            query,
            pages: opts.pages as PageRecord[],
            topK: opts.topK as number,
            nowMs: opts.nowMs as number,
          }),
      },
    } as never);
    const schema = tool.parameters.properties as Record<string, { enum?: string[] }>;
    expect(schema.type?.enum).toContain("skill");
    const res = await tool.execute(
      { query: "如何排查 Java 虚拟线程问题", type: "skill", includeEvidence: false },
      {},
      {},
    );
    expect(res.ok).toBe(true);
    const data = res.data as { items: Array<{ pageId: string }>; pageType: string };
    expect(data.pageType).toBe("skill");
    expect(data.items.map((it) => it.pageId)).toEqual(["skill-debug"]);
    expect(res.text).toContain("技能");
    const bad = await tool.execute({ query: "x", type: "unknown" }, {}, {});
    expect(bad.ok).toBe(false);
    expect(bad.code).toBe("AW_BAD_REQUEST");
  });

  it("accepts Chinese and nested Chinese knowledge pack paths while rejecting unsafe paths", () => {
    expect(parseKnowledgePackManifest(validManifest("docs/Java平台与运行机制.md")).ok).toBe(true);
    expect(parseKnowledgePackManifest(validManifest("docs/工程实践/评审清单.md")).ok).toBe(true);
    expect(parseKnowledgePackManifest(validManifest("docs/软件工程原则与评审清单.md")).ok).toBe(
      true,
    );
    for (const badPath of [
      "docs/../secret.md",
      "docs//a.md",
      "/docs/a.md",
      "docs/a.txt",
      "docs/中文\u0001.md",
      "docs/中文\\a.md",
      `docs/${"长".repeat(90)}.md`,
    ]) {
      expect(parseKnowledgePackManifest(validManifest(badPath)).ok, badPath).toBe(false);
    }
  });

  it("includes skill invocation guidance in the slow snapshot", () => {
    const text = buildSnapshotText({
      version: "0.12.0",
      config: DEFAULT_CONFIG,
      probe: { available: 14, total: 14 } as never,
      degraded: [],
      lastTraces: [],
    });
    expect(text).toContain('awiki_memory_search（技能页可用 type="skill"）');
    expect(text).toContain("awiki_search/awiki_read");
    expect(text).toContain("先调用知识库检索");
    expect(
      buildSnapshotText({
        version: "0.12.0",
        config: { ...DEFAULT_CONFIG, recall: { ...DEFAULT_CONFIG.recall, enabled: false } },
        probe: { available: 14, total: 14 } as never,
        degraded: [],
        lastTraces: [],
      }),
    ).toBe("");
  });
});
