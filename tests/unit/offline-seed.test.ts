/**
 * 内置离线知识种子单测：语料数量/来源白名单/唯一 ID、幂等导入、内容更新替换与失败隔离。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { OFFLINE_KNOWLEDGE_SEEDS, OFFLINE_SEED_COUNT } from "../../src/knowledge/offline-seeds";
import {
  offlineSeedDocId,
  offlineSeedSourcePath,
  seedOfflineKnowledge,
} from "../../src/host/offline-seed";

describe("bundled official offline seeds", () => {
  it("contains Java and DSH official-source summaries with unique ids and https sources", () => {
    expect(OFFLINE_SEED_COUNT).toBe(8);
    expect(OFFLINE_KNOWLEDGE_SEEDS.filter((seed) => seed.category === "java")).toHaveLength(4);
    expect(OFFLINE_KNOWLEDGE_SEEDS.filter((seed) => seed.category === "dsh")).toHaveLength(4);
    expect(new Set(OFFLINE_KNOWLEDGE_SEEDS.map((seed) => seed.id)).size).toBe(8);
    for (const seed of OFFLINE_KNOWLEDGE_SEEDS) {
      expect(seed.id).toMatch(/^[a-z0-9][a-z0-9-]{2,60}$/);
      expect(seed.title.length).toBeGreaterThan(4);
      expect(seed.text.length).toBeGreaterThan(300);
      expect(seed.text).not.toContain("<script");
      expect(seed.text).not.toContain("javascript:");
      expect(seed.sourceUrl.startsWith("https://")).toBe(true);
      expect(
        seed.siteDomain === "dev.java" ||
          seed.siteDomain === "docs.oracle.com" ||
          seed.siteDomain === "github.com/deepseek-ai/deepseek-harness",
      ).toBe(true);
      expect(seed.capturedAt).toBe("2026-12-21");
      expect(offlineSeedDocId(seed.id)).toMatch(/^[a-f0-9]{16}$/);
      expect(offlineSeedSourcePath(seed)).toBe(`offline:${seed.category}:${seed.id}`);
    }
  });

  it("imports idempotently, requests replace on content change and isolates per-seed failures", async () => {
    let call = 0;
    const planSyntheticImport = vi.fn(async (input: Record<string, unknown>) => {
      call += 1;
      if (call === 2) throw new Error("disk full");
      if (call === 3) {
        return { kind: "unchanged", docId: input.docId };
      }
      return { kind: "ready", docId: input.docId, realPath: input.sourcePath };
    });
    const executeImport = vi.fn(async () => ({ outcome: "imported" }));
    const warn = vi.fn();
    const stats = await seedOfflineKnowledge({
      importer: {
        planSyntheticImport: planSyntheticImport as never,
        executeImport: executeImport as never,
      },
      logger: { warn },
      seeds: OFFLINE_KNOWLEDGE_SEEDS.slice(0, 4),
    });
    expect(stats).toEqual({ total: 4, imported: 2, replaced: 0, unchanged: 1, failed: 1 });
    expect(executeImport).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("disk full"));
    const first = planSyntheticImport.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(first).toMatchObject({
      sourceType: "offline",
      kbId: "general",
      replace: true,
      sourcePath: `offline:java:${OFFLINE_KNOWLEDGE_SEEDS[0]!.id}`,
      sourceName: OFFLINE_KNOWLEDGE_SEEDS[0]!.title,
    });
    expect(first.sourceMeta).toMatchObject({
      siteDomain: OFFLINE_KNOWLEDGE_SEEDS[0]!.siteDomain,
      capturedAt: "2026-12-21",
      sourceUrl: OFFLINE_KNOWLEDGE_SEEDS[0]!.sourceUrl,
    });
  });

  it("counts replaced when content updates for an existing deterministic docId", async () => {
    const executeImport = vi.fn(async () => ({ outcome: "replaced" }));
    const stats = await seedOfflineKnowledge({
      importer: {
        planSyntheticImport: vi.fn(async () => ({ kind: "ready" })) as never,
        executeImport: executeImport as never,
      },
      seeds: OFFLINE_KNOWLEDGE_SEEDS.slice(0, 2),
    });
    expect(stats).toEqual({ total: 2, imported: 0, replaced: 2, unchanged: 0, failed: 0 });
  });
});
