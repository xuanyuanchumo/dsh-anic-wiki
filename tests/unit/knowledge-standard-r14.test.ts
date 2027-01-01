/**
 * 第十四轮知识与调用规范单测：技能页章节标准、技能质量完整性、知识包 docType 元数据与技能页修复提案。
 */
import { describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import path from "node:path";
import type { PageRecord, ProposalRecord } from "../../src/contracts/ports";
import { sha256Hex } from "../../src/core/hash";
import { buildKnowledgeQualityReport } from "../../src/engines/quality";
import {
  describeDocumentSource,
  PACK_DOC_TYPES,
  sanitizeSourceMeta,
} from "../../src/shared/document-source";
import {
  missingRequiredSections,
  PAGE_BASE_SECTIONS,
  requiredSectionsForType,
  SKILL_EXTRA_SECTIONS,
} from "../../src/shared/knowledge-standard";
import { PAGE_TYPE_LABELS } from "../../src/shared/page-types";
import { parseKnowledgePackManifest, packEntrySourceMeta } from "../../src/knowledge/pack-manifest";
import { createLintTool } from "../../src/tools/lint";
import { ErrorBookStore } from "../../src/stores/errorbook-store";
import type { ToolRuntime } from "../../src/tools/types";

const NOW = "2027-01-01T00:00:00.000Z";
const S1 = "a1b2c3d4e5f6a7b8#0@0011223344556677";
const S2 = "b1b2c3d4e5f6a7b8#1@1122334455667788";
const SKILL_BODY =
  "## Key Facts\n- 事实一\n\n## Procedure\n- 执行步骤\n\n## Verification\n- 验证结果\n\n## Related Pages\n- [[other]]\n\n## Related Sources\n- 来源";

function page(overrides: Partial<PageRecord> & { pageId: string }): PageRecord {
  return {
    title: `标题 ${overrides.pageId}`,
    type: "concept",
    aliases: [],
    tags: [],
    summary: "摘要",
    body: SKILL_BODY,
    sources: [S1, S2],
    updated: "2026-12-20T00:00:00.000Z",
    contentHash: "h",
    sha256: "s",
    ...overrides,
  };
}

function starterManifest(pathValue = "docs/知识库知识编写与质量规范.md", docType?: string) {
  return {
    schemaVersion: 1,
    id: "anic-wiki.starter",
    version: "1.2.0",
    title: "中文知识包",
    updated: "2027-01-01",
    entries: [
      {
        path: pathValue,
        title: "知识库知识编写与质量规范",
        category: "knowledge",
        ...(docType !== undefined ? { docType } : {}),
        sourceUrl: "https://diataxis.fr/",
        siteDomain: "diataxis.fr",
        capturedAt: "2027-01-01",
        sha256: "a".repeat(64),
        bytes: 100,
        kbId: "general",
      },
    ],
    sources: ["https://diataxis.fr/"],
  };
}

describe("round 14 knowledge standard and pack docType", () => {
  it("shares chapter requirements for base, skill and exempt page types", () => {
    expect(requiredSectionsForType("concept")).toEqual([...PAGE_BASE_SECTIONS]);
    expect(requiredSectionsForType("skill")).toEqual([
      ...PAGE_BASE_SECTIONS,
      ...SKILL_EXTRA_SECTIONS,
    ]);
    expect(requiredSectionsForType("daily")).toEqual([]);
    expect(requiredSectionsForType("query")).toEqual([]);
    expect(missingRequiredSections("skill", SKILL_BODY)).toEqual([]);
    expect(
      missingRequiredSections(
        "skill",
        "## Key Facts\n提到 ## Procedure 但并没有对应章节\n## Related Pages\n## Related Sources",
      ),
    ).toEqual(["## Procedure", "## Verification"]);
  });

  it("scores skill pages with Procedure/Verification and applicability in completeness", () => {
    const complete = buildKnowledgeQualityReport(
      [
        page({
          pageId: "skill-ok",
          type: "skill",
          kbId: "general",
          appliesTo: { language: "typescript" },
        }),
      ],
      NOW,
    );
    expect(complete.dimensionAverages.completeness).toBe(40);
    expect(complete.averageScore).toBeGreaterThanOrEqual(85);
    const incomplete = buildKnowledgeQualityReport(
      [
        page({
          pageId: "skill-missing",
          type: "skill",
          kbId: "general",
          body: "## Key Facts\n- 只有事实\n\n## Related Pages\n- 无\n\n## Related Sources\n- 无",
          sources: [S1],
          updated: "2024-01-01T00:00:00.000Z",
        }),
      ],
      NOW,
    );
    expect(incomplete.dimensionAverages.completeness).toBe(14);
    expect(incomplete.lowQuality[0]?.weak).toContain("completeness");
  });

  it("validates optional pack docType and surfaces it in source metadata/labels", () => {
    expect(PACK_DOC_TYPES).toEqual(["skill", "concept", "reference"]);
    expect(PAGE_TYPE_LABELS.skill).toBe("技能");
    const parsed = parseKnowledgePackManifest(starterManifest(undefined, "skill"));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.entries[0]?.docType).toBe("skill");
    const meta = packEntrySourceMeta(parsed.value, parsed.value.entries[0]!);
    expect(meta.packDocType).toBe("skill");
    expect(describeDocumentSource("pack", meta)).toContain("· 技能");
    expect(
      sanitizeSourceMeta({ packId: "anic-wiki.starter", packDocType: "skill" }).packDocType,
    ).toBe("skill");
    expect(sanitizeSourceMeta({ packDocType: "bogus" }).packDocType).toBeUndefined();
    expect(parseKnowledgePackManifest(starterManifest(undefined, "bogus")).ok).toBe(false);
  });

  it("ships starter 1.2.0 with 13 typed Chinese documents including the standards guide", async () => {
    const packDir = path.join(process.cwd(), "packs", "starter");
    const manifest = JSON.parse(await fs.readFile(path.join(packDir, "pack.json"), "utf8")) as {
      version: string;
      entries: Array<{ path: string; docType?: string }>;
    };
    expect(manifest.version).toBe("1.2.0");
    expect(manifest.entries).toHaveLength(13);
    expect(
      manifest.entries.every((e) => e.path.startsWith("docs/") && e.path.endsWith(".md")),
    ).toBe(true);
    const types = manifest.entries.map((e) => e.docType);
    expect(types.filter((t) => t === "skill")).toHaveLength(5);
    expect(types.filter((t) => t === "concept")).toHaveLength(6);
    expect(types.filter((t) => t === "reference")).toHaveLength(2);
    const norms = manifest.entries.find((e) => e.path === "docs/知识库知识编写与质量规范.md");
    expect(norms?.docType).toBe("skill");
    expect(await fs.readFile(path.join(packDir, norms!.path), "utf8")).toContain("## Procedure");
  });

  it("awiki_lint fix adds Procedure and Verification for incomplete skill pages", async () => {
    const errorBook = new ErrorBookStore();
    const saved: ProposalRecord[] = [];
    const brokenBody = "## Key Facts\n\n- 事实\n";
    const broken = page({
      pageId: "skill-broken",
      type: "skill",
      body: brokenBody,
      sources: ["[[skill-broken]]"],
      contentHash: sha256Hex(brokenBody),
    });
    const wiki = {
      kind: "memory" as const,
      listPages: async () => [broken],
      getPage: async (id: string) => (id === broken.pageId ? broken : undefined),
      readIndex: async () => "# Index\n\n- [[skill-broken]]\n",
      writeIndex: async () => undefined,
      commit: async () => ({ pageId: "skill-broken", sha256: "next" }),
    };
    const rt = {
      wiki,
      proposals: {
        save: async (p: ProposalRecord) => {
          saved.push(p);
        },
      },
      errorBook,
      now: () => new Date(NOW),
      publishProposal: async () => ({ status: "committed", sha256: "next" }),
    } as unknown as ToolRuntime;
    const tool = createLintTool(rt);
    const res = await tool.execute({ fix: true }, {}, {});
    const data = res.data as { fix?: { status?: string; pageId?: string } };
    expect(data.fix?.status).toBe("committed");
    expect(data.fix?.pageId).toBe("skill-broken");
    expect(saved).toHaveLength(1);
    const body = saved[0]?.patch?.body ?? "";
    expect(body).toContain("## Procedure");
    expect(body).toContain("## Verification");
    expect(saved[0]?.summary).toContain("## Procedure");
    expect(saved[0]?.summary).toContain("## Verification");
  });
});
