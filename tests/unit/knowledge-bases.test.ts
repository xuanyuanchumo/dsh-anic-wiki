/**
 * 多知识库分型纯模型与配置规范化测试（FR-29）：内置三类、自定义扩展、边界拒绝与降级。
 */
import { describe, expect, it } from "vite-plus/test";
import {
  BUILTIN_KNOWLEDGE_BASES,
  DEFAULT_KB_ID,
  MAX_CUSTOM_KNOWLEDGE_BASES,
  buildKnowledgeBaseDescriptors,
  buildKnowledgeBaseSummaries,
  dailyFileStem,
  dailyPageIdFor,
  defaultKnowledgeBaseSummaries,
  documentKnowledgeBaseId,
  inferLegacyKnowledgeBaseId,
  isDailyFileStem,
  isDailyPageId,
  isKnownKnowledgeBaseId,
  legacyDailyPageId,
  normalizeCustomKnowledgeBase,
  normalizeCustomKnowledgeBaseList,
  normalizeKnowledgeBaseId,
  normalizeKnowledgeBaseScope,
  pageKnowledgeBaseId,
  qualifiedDailyPageId,
  resolveCaptureTarget,
  resolveDailyPageTarget,
} from "../../src/shared/knowledge-bases";
import { createLiveConfig, normalizeConfig } from "../../src/config-normalize";

describe("knowledge-base domain model", () => {
  it("exposes built-in general / experience / project knowledge bases in stable order", () => {
    expect(BUILTIN_KNOWLEDGE_BASES.map((kb) => kb.id)).toEqual([
      "general",
      "experience",
      "project",
    ]);
    expect(BUILTIN_KNOWLEDGE_BASES.map((kb) => kb.kind)).toEqual([
      "general",
      "experience",
      "project",
    ]);
    expect(BUILTIN_KNOWLEDGE_BASES.every((kb) => kb.builtin && kb.captureMode === "proposal")).toBe(
      true,
    );
    expect(DEFAULT_KB_ID).toBe("general");
    const descriptors = buildKnowledgeBaseDescriptors([]);
    expect(isKnownKnowledgeBaseId(descriptors, "experience")).toBe(true);
    expect(isKnownKnowledgeBaseId(descriptors, "unknown")).toBe(false);
  });

  it("validates knowledge-base ids against traversal, case, length and charset", () => {
    expect(normalizeKnowledgeBaseId("  My-Team_KB ")).toBeUndefined();
    expect(normalizeKnowledgeBaseId("My-KB")).toBe("my-kb");
    expect(normalizeKnowledgeBaseId("ops-2026")).toBe("ops-2026");
    for (const bad of ["../evil", "a", "a/b", "a.b", "-abc", "中文库", "x".repeat(33), 42, null]) {
      expect(normalizeKnowledgeBaseId(bad)).toBeUndefined();
    }
  });

  it("normalizes custom entries and rejects builtin shadowing, duplicates and overflow", () => {
    const valid = normalizeCustomKnowledgeBase({
      id: "Ops-Runbook",
      label: " 运维手册 ",
      description: " 值班流程 ",
      captureMode: "off",
    });
    expect(valid).toEqual({
      ok: true,
      value: { id: "ops-runbook", label: "运维手册", description: "值班流程", captureMode: "off" },
    });
    expect(normalizeCustomKnowledgeBase({ id: "general", label: "覆盖" })).toMatchObject({
      ok: false,
      reason: "builtin_id",
    });
    expect(normalizeCustomKnowledgeBase({ id: "ops", label: "   " })).toMatchObject({
      ok: false,
      reason: "invalid_label",
    });
    expect(
      normalizeCustomKnowledgeBase({ id: "ops", label: "x", captureMode: "auto" }),
    ).toMatchObject({ ok: false, reason: "invalid_capture_mode" });
    expect(normalizeCustomKnowledgeBase(null)).toMatchObject({ ok: false });

    const parsed = normalizeCustomKnowledgeBaseList([
      { id: "ops", label: "运维" },
      { id: "ops", label: "重复" },
      { id: "project", label: "冲突" },
      { id: "team", label: "团队", captureMode: "proposal" },
    ]);
    expect(parsed.degraded).toBe(true);
    expect(parsed.items.map((item) => item.id)).toEqual(["ops", "team"]);
    expect(normalizeCustomKnowledgeBaseList("bad")).toEqual({ items: [], degraded: true });
    expect(normalizeCustomKnowledgeBaseList(undefined)).toEqual({ items: [], degraded: false });

    const many = Array.from({ length: MAX_CUSTOM_KNOWLEDGE_BASES + 2 }, (_, i) => ({
      id: `team-${i}`,
      label: `团队 ${i}`,
    }));
    const capped = normalizeCustomKnowledgeBaseList(many);
    expect(capped.items).toHaveLength(MAX_CUSTOM_KNOWLEDGE_BASES);
    expect(capped.degraded).toBe(true);
    const descriptors = buildKnowledgeBaseDescriptors(capped.items);
    expect(descriptors).toHaveLength(3 + MAX_CUSTOM_KNOWLEDGE_BASES);
    expect(descriptors[3]).toMatchObject({ id: "team-0", kind: "custom", builtin: false });
  });

  it("normalizes recall scope and infers legacy page/document ownership", () => {
    const descriptors = buildKnowledgeBaseDescriptors([
      { id: "ops", label: "运维", description: "", captureMode: "proposal" },
    ]);
    const scope = normalizeKnowledgeBaseScope(
      ["ops", "general", "ops", "missing", "../x"],
      descriptors,
    );
    expect(scope).toEqual({ kbIds: ["ops", "general"], degraded: true });
    expect(normalizeKnowledgeBaseScope([], descriptors)).toEqual({ kbIds: [], degraded: false });
    expect(normalizeKnowledgeBaseScope("project", descriptors)).toEqual({
      kbIds: [],
      degraded: true,
    });

    expect(inferLegacyKnowledgeBaseId("project")).toBe("project");
    expect(inferLegacyKnowledgeBaseId("concept")).toBe("general");
    expect(pageKnowledgeBaseId({ type: "project" })).toBe("project");
    expect(pageKnowledgeBaseId({ type: "concept", kbId: "experience" })).toBe("experience");
    expect(pageKnowledgeBaseId({ type: "concept", kbId: "bad/id" })).toBe("general");
    expect(documentKnowledgeBaseId({})).toBe("general");
    expect(documentKnowledgeBaseId({ kbId: "experience" })).toBe("experience");
  });

  it("builds deterministic summaries with default fallback", () => {
    const summaries = buildKnowledgeBaseSummaries(
      BUILTIN_KNOWLEDGE_BASES,
      { general: 2 },
      { project: 1 },
    );
    expect(summaries.map((s) => [s.id, s.documents, s.pages])).toEqual([
      ["general", 2, 0],
      ["experience", 0, 0],
      ["project", 0, 1],
    ]);
    expect(defaultKnowledgeBaseSummaries().map((s) => s.id)).toEqual([
      "general",
      "experience",
      "project",
    ]);
  });

  it("resolves daily chronicle page IDs per knowledge base with legacy compatibility", () => {
    const date = "2026-12-20";
    expect(legacyDailyPageId(date)).toBe("daily-2026-12-20");
    expect(dailyPageIdFor("general", date)).toBe("daily-2026-12-20");
    expect(dailyPageIdFor("ops", date)).toBe("daily-ops-2026-12-20");
    expect(qualifiedDailyPageId("general", date)).toBe("daily-general-2026-12-20");
    expect(isDailyPageId("daily-2026-12-20")).toBe(true);
    expect(isDailyPageId("daily-ops-2026-12-20")).toBe(true);
    expect(isDailyPageId("daily-ops")).toBe(false);
    expect(dailyFileStem("daily-2026-12-20")).toBe("2026-12-20");
    expect(dailyFileStem("daily-ops-2026-12-20")).toBe("ops-2026-12-20");
    expect(dailyFileStem("ops-page")).toBeUndefined();
    expect(isDailyFileStem("2026-12-20")).toBe(true);
    expect(isDailyFileStem("ops-2026-12-20")).toBe(true);
    expect(isDailyFileStem("ops-page")).toBe(false);

    expect(
      resolveDailyPageTarget({ kbId: "general", date, qualifiedExists: false, legacy: null }),
    ).toMatchObject({ pageId: "daily-2026-12-20", legacyConflict: false });
    expect(
      resolveDailyPageTarget({ kbId: "ops", date, qualifiedExists: false, legacy: null }),
    ).toMatchObject({ pageId: "daily-ops-2026-12-20", legacyConflict: false });
    expect(
      resolveDailyPageTarget({
        kbId: "general",
        date,
        qualifiedExists: false,
        legacy: { type: "daily" },
      }),
    ).toMatchObject({ pageId: "daily-2026-12-20", legacyConflict: false });
    expect(
      resolveDailyPageTarget({
        kbId: "ops",
        date,
        qualifiedExists: false,
        legacy: { type: "daily", kbId: "general" },
      }),
    ).toMatchObject({ pageId: "daily-ops-2026-12-20", legacyConflict: true });
    expect(
      resolveDailyPageTarget({
        kbId: "ops",
        date,
        qualifiedExists: false,
        legacy: { type: "daily", kbId: "ops" },
      }),
    ).toMatchObject({ pageId: "daily-2026-12-20", legacyConflict: false });
    expect(
      resolveDailyPageTarget({
        kbId: "ops",
        date,
        qualifiedExists: true,
        legacy: { type: "daily", kbId: "ops" },
      }),
    ).toMatchObject({ pageId: "daily-ops-2026-12-20", legacyConflict: false });
    expect(
      resolveDailyPageTarget({
        kbId: "general",
        date,
        qualifiedExists: false,
        legacy: { type: "daily", kbId: "project" },
      }),
    ).toMatchObject({ pageId: "daily-general-2026-12-20", legacyConflict: true });
  });

  it("resolves auto-capture target and capture mode from defaultWrite", () => {
    const descriptors = buildKnowledgeBaseDescriptors([
      { id: "ops", label: "运维", description: "", captureMode: "off" },
      { id: "team", label: "团队", description: "", captureMode: "proposal" },
    ]);
    expect(resolveCaptureTarget(descriptors, "ops")).toEqual({
      kbId: "ops",
      captureMode: "off",
    });
    expect(resolveCaptureTarget(descriptors, "team")).toEqual({
      kbId: "team",
      captureMode: "proposal",
    });
    expect(resolveCaptureTarget(descriptors, "experience")).toEqual({
      kbId: "experience",
      captureMode: "proposal",
    });
    expect(resolveCaptureTarget(descriptors, "missing")).toEqual({
      kbId: "general",
      captureMode: "proposal",
    });
    expect(resolveCaptureTarget(descriptors, "../bad")).toEqual({
      kbId: "general",
      captureMode: "proposal",
    });
  });
});

describe("knowledge-base config normalization", () => {
  it("defaults safely when config omits knowledgeBases", () => {
    const { cfg, degraded } = normalizeConfig({});
    expect(cfg.knowledgeBases).toEqual({ defaultWrite: "general", recallScope: [], custom: [] });
    expect(degraded).toEqual([]);
  });

  it("keeps valid custom bases, defaultWrite and scoped recall while reporting invalid items", () => {
    const { cfg, degraded } = normalizeConfig({
      knowledgeBases: {
        defaultWrite: "ops",
        recallScope: ["ops", "project", "ops", "missing"],
        custom: [
          { id: "ops", label: "运维知识库", description: "值班与发布", captureMode: "off" },
          { id: "ops", label: "重复" },
          { id: "Bad/Id", label: "非法" },
        ],
      },
    });
    expect(cfg.knowledgeBases.defaultWrite).toBe("ops");
    expect(cfg.knowledgeBases.recallScope).toEqual(["ops", "project"]);
    expect(cfg.knowledgeBases.custom).toEqual([
      { id: "ops", label: "运维知识库", description: "值班与发布", captureMode: "off" },
    ]);
    expect(degraded).toEqual(
      expect.arrayContaining(["config:knowledgeBases.custom", "config:knowledgeBases.recallScope"]),
    );
    expect(degraded).not.toContain("config:knowledgeBases.defaultWrite");
  });

  it("falls back unknown defaultWrite / recallScope to safe values with degraded reasons", () => {
    const { cfg, degraded } = normalizeConfig({
      knowledgeBases: {
        defaultWrite: "missing",
        recallScope: "not-array",
        custom: "not-array",
      },
    });
    expect(cfg.knowledgeBases).toEqual({ defaultWrite: "general", recallScope: [], custom: [] });
    expect(degraded).toEqual(
      expect.arrayContaining([
        "config:knowledgeBases.defaultWrite",
        "config:knowledgeBases.recallScope",
        "config:knowledgeBases.custom",
      ]),
    );
  });

  it("reads volatile knowledge-base config live through createLiveConfig", () => {
    let value: Record<string, unknown> = {
      knowledgeBases: { defaultWrite: "general", custom: [] },
    };
    const holder = {
      get knowledgeBases() {
        return { get: () => value.knowledgeBases };
      },
    };
    const live = createLiveConfig(holder as unknown);
    expect(live.config.knowledgeBases.defaultWrite).toBe("general");
    value = {
      knowledgeBases: {
        defaultWrite: "ops",
        custom: [{ id: "ops", label: "运维", description: "", captureMode: "proposal" }],
      },
    };
    expect(live.config.knowledgeBases.defaultWrite).toBe("ops");
    expect(live.config.knowledgeBases.custom[0]?.id).toBe("ops");
  });
});
