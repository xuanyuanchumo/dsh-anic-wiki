/**
 * 第十九轮（v0.18.0）集成测试 FR-91：诊断建议 → 生命周期元数据修复闭环。
 * 覆盖：弱技能页（缺适用性/单来源/陈旧）→ update 补齐 sources/appliesTo/validFrom/validUntil/refreshUpdated
 * → 分数提升且对应建议消失 → 显式清空字段 → 设置 supersededBy 后退出检索/诊断只读 → 环检测拒绝 → 解除取代恢复。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createRuntime } from "../../src/host/runtime";
import { handles, makeFakeCtx, makeTemp, resetRuntimeHarness, sampleDoc } from "./runtime-helpers";

afterEach(resetRuntimeHarness);

interface PageQuality {
  score: number;
  grade: string;
  weak: string[];
  dimensions: Array<{ key: string; score: number; max: number }>;
  hints: Array<{ dimension: string; code: string; text: string }>;
}

interface ReadPageData {
  pageId: string;
  type: string;
  content: string;
  sources: string[];
  updated: string;
  appliesTo?: { language?: string; versionRange?: string; environment?: string };
  validFrom?: string;
  validUntil?: string;
  supersededBy?: string;
  archived?: boolean;
  quality?: PageQuality;
}

const DAY_MS = 86_400_000;

describe("round 19 lifecycle metadata remediation integration", () => {
  it("closes diagnosis hints with sources/appliesTo/validity/refreshUpdated and supersede lifecycle", async () => {
    const dir = await makeTemp();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    let current = new Date("2027-01-02T08:00:00.000Z");
    const { ctx, state } = makeFakeCtx();
    const handle = await createRuntime(
      ctx,
      { recall: { enabled: false }, ui: { enabled: false } },
      { now: () => current, env, cwd: dir, idSeed: "r19" },
    );
    handles.push(handle);
    const exec = async (name: string, args: unknown = {}) =>
      state.tools.get(name)!.execute(args, {}, {});

    const samplePath = path.join(dir, "sample.md");
    await fs.writeFile(samplePath, sampleDoc, "utf8");
    const imported = await exec("awiki_import", { path: samplePath });
    expect(imported.ok).toBe(true);
    const docId = (imported.data as { docId: string }).docId;
    const compiled = await exec("awiki_compile", {
      docId,
      chunkIds: [0],
      type: "skill",
      summary: "元数据修复集成测试技能页",
      title: "元数据修复集成测试技能页",
      targetPageId: "remediation-page",
    });
    expect(compiled.ok).toBe(true);
    expect((compiled.data as { committed: boolean }).committed).toBe(true);

    const peerSave = await exec("awiki_memory_save", {
      content: "替代页面保留的新事实。",
      title: "替代页面",
    });
    expect(peerSave.ok).toBe(true);
    const peerPageId = (peerSave.data as { pageId: string }).pageId;
    expect(peerPageId).not.toBe("remediation-page");

    // 初始诊断：单来源 + 技能页缺适用性
    const initial = await exec("awiki_read", { pageId: "remediation-page" });
    expect(initial.ok).toBe(true);
    const initialData = initial.data as ReadPageData;
    const initialCodes = initialData.quality!.hints.map((h) => h.code);
    expect(initialCodes).toContain("single_trace");
    expect(initialCodes).toContain("missing_applicability");
    expect(initialData.sources).toHaveLength(1);
    const evidenceRef = initialData.sources[0]!;
    expect(evidenceRef.startsWith(`${docId}#0@`)).toBe(true);

    // 推进时钟超过一年：出现 stale_year 建议
    current = new Date(current.getTime() + 400 * DAY_MS);
    const stale = await exec("awiki_read", { pageId: "remediation-page" });
    const staleData = stale.data as ReadPageData;
    expect(staleData.quality!.hints.map((h) => h.code)).toContain("stale_year");
    const staleFreshness = staleData.quality!.dimensions.find((d) => d.key === "freshness")!;
    expect(staleFreshness.score).toBeLessThan(staleFreshness.max);

    // 不合法的元数据被拒绝，且不产生写入
    for (const invalid of [
      { sources: ["not-a-trace"] },
      { appliesTo: { versionRange: "latest" } },
      { validFrom: "2027-02-30" },
      { validUntil: "2020-13-40" },
      { supersededBy: "remediation-page" },
      { supersededBy: peerPageId, refreshUpdated: "yes" },
    ]) {
      const rejected = await exec("awiki_lifecycle", {
        action: "update",
        pageId: "remediation-page",
        ...invalid,
      });
      expect(rejected.ok).toBe(false);
      expect(rejected.code).toBe("AW_BAD_REQUEST");
    }

    // 一次 update 补齐：双来源 + 适用范围 + 有效期 + 刷新 updated
    const fixed = await exec("awiki_lifecycle", {
      action: "update",
      pageId: "remediation-page",
      sources: [evidenceRef, "session:0123456789abcdef"],
      appliesTo: { language: "TypeScript", versionRange: ">=18 <21", environment: " Node " },
      validFrom: "2027-01-01",
      validUntil: "2030-01-01T08:00:00+08:00",
      refreshUpdated: true,
    });
    expect(fixed.ok).toBe(true);
    const fixedData = fixed.data as {
      committed: boolean;
      updatedFields: string[];
      sha256: string;
    };
    expect(fixedData.committed).toBe(true);
    expect(fixedData.updatedFields).toEqual([
      "sources",
      "appliesTo",
      "validFrom",
      "validUntil",
      "refreshUpdated",
    ]);

    const afterFix = await exec("awiki_read", { pageId: "remediation-page" });
    expect(afterFix.ok).toBe(true);
    const afterData = afterFix.data as ReadPageData;
    expect(afterData.sources).toEqual([evidenceRef, "session:0123456789abcdef"]);
    expect(afterData.appliesTo).toEqual({
      language: "typescript",
      versionRange: ">=18 <21",
      environment: "node",
    });
    expect(afterData.validFrom).toBe("2027-01-01T00:00:00.000Z");
    expect(afterData.validUntil).toBe("2030-01-01T00:00:00.000Z");
    expect(afterData.updated).toBe(current.toISOString());
    const afterCodes = afterData.quality!.hints.map((h) => h.code);
    expect(afterCodes).not.toContain("single_trace");
    expect(afterCodes).not.toContain("missing_applicability");
    expect(afterCodes).not.toContain("stale_year");
    expect(afterData.quality!.dimensions.find((d) => d.key === "traceability")).toEqual({
      key: "traceability",
      score: 25,
      max: 25,
    });
    expect(afterData.quality!.dimensions.find((d) => d.key === "freshness")).toEqual({
      key: "freshness",
      score: 20,
      max: 20,
    });
    expect(afterData.quality!.score).toBeGreaterThan(staleData.quality!.score);

    // 单独 refreshUpdated（不改其它字段）也能刷新 updated 并保持元数据
    current = new Date(current.getTime() + 500 * DAY_MS);
    const touchOnly = await exec("awiki_lifecycle", {
      action: "update",
      pageId: "remediation-page",
      refreshUpdated: true,
    });
    expect(touchOnly.ok).toBe(true);
    expect((touchOnly.data as { updatedFields: string[] }).updatedFields).toEqual([
      "refreshUpdated",
    ]);
    const touched = (await exec("awiki_read", { pageId: "remediation-page" })).data as ReadPageData;
    expect(touched.updated).toBe(current.toISOString());
    expect(touched.sources).toEqual([evidenceRef, "session:0123456789abcdef"]);
    expect(touched.quality!.hints.map((h) => h.code)).not.toContain("stale_year");

    // 显式清空：sources=[]、appliesTo={}、validFrom/validUntil="" → 建议回归但页面仍保留
    current = new Date(current.getTime() + 1000);
    const cleared = await exec("awiki_lifecycle", {
      action: "update",
      pageId: "remediation-page",
      sources: [],
      appliesTo: {},
      validFrom: "",
      validUntil: "",
    });
    expect(cleared.ok).toBe(true);
    expect((cleared.data as { updatedFields: string[] }).updatedFields).toEqual([
      "sources",
      "appliesTo",
      "validFrom",
      "validUntil",
    ]);
    const afterClear = (await exec("awiki_read", { pageId: "remediation-page" }))
      .data as ReadPageData;
    expect(afterClear.sources).toEqual([]);
    expect(afterClear.appliesTo).toBeUndefined();
    expect(afterClear.validFrom).toBeUndefined();
    expect(afterClear.validUntil).toBeUndefined();
    expect(afterClear.updated).toBe(current.toISOString());
    const clearedCodes = afterClear.quality!.hints.map((h) => h.code);
    expect(clearedCodes).toContain("no_trace");
    expect(clearedCodes).toContain("missing_applicability");

    // 设置 supersededBy：页面仍可只读，但不再输出质量诊断（退出活跃集合）
    const superseded = await exec("awiki_lifecycle", {
      action: "update",
      pageId: "remediation-page",
      supersededBy: peerPageId,
    });
    expect(superseded.ok).toBe(true);
    expect((superseded.data as { updatedFields: string[] }).updatedFields).toEqual([
      "supersededBy",
    ]);
    const supersededRead = await exec("awiki_read", { pageId: "remediation-page" });
    expect(supersededRead.ok).toBe(true);
    const supersededData = supersededRead.data as ReadPageData;
    expect(supersededData.supersededBy).toBe(peerPageId);
    expect(supersededData.quality).toBeUndefined();
    expect("quality" in supersededData).toBe(false);
    expect(supersededRead.text).toContain(`已由 [[${peerPageId}]] 取代`);

    // 取代环与跨页自指拒绝：peer → remediation-page 会成环
    const cyclic = await exec("awiki_lifecycle", {
      action: "update",
      pageId: peerPageId,
      supersededBy: "remediation-page",
    });
    expect(cyclic.ok).toBe(false);
    expect(cyclic.code).toBe("AW_BAD_REQUEST");
    expect(cyclic.text).toContain("取代环");

    // 空字符串解除取代：恢复活跃与质量诊断
    const released = await exec("awiki_lifecycle", {
      action: "update",
      pageId: "remediation-page",
      supersededBy: "",
    });
    expect(released.ok).toBe(true);
    const releasedRead = (await exec("awiki_read", { pageId: "remediation-page" }))
      .data as ReadPageData;
    expect(releasedRead.supersededBy).toBeUndefined();
    expect(releasedRead.quality?.dimensions).toHaveLength(4);
  });
});
