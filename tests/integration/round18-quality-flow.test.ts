/**
 * 第十八轮（v0.17.0）集成测试：FR-90 awiki_read(pageId) 页面正文窗口 + 质量诊断 →
 * awiki_lifecycle(update) 修复后分数提升/建议消失 → 归档后只读可访问但无质量诊断 → 恢复后恢复诊断。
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
  title: string;
  content: string;
  offset: number;
  length: number;
  truncated: boolean;
  nextOffset?: number;
  archived?: boolean;
  quality?: PageQuality;
}

const WEAK_BODY = "## Key Facts\n\n- 只有一条事实，缺少其它章节。\n";
const IMPROVED_BODY = [
  "## Key Facts",
  "",
  "- 事实一：完整记录核心知识。",
  "",
  "## Related Pages",
  "",
  "- 暂无关联页面。",
  "",
  "## Related Sources",
  "",
  "- 来源一：示例文档。",
  "",
].join("\n");

describe("round 18 page quality diagnosis integration", () => {
  it("reads pages via awiki_read, diagnoses quality, improves via lifecycle and handles archive/restore", async () => {
    const dir = await makeTemp();
    const env = {
      ...process.env,
      ANIC_WIKI_HOME: path.join(dir, "home"),
      DSH_HOME: path.join(dir, "dsh"),
    };
    const current = new Date("2027-01-02T08:00:00.000Z");
    const { ctx, state } = makeFakeCtx();
    const handle = await createRuntime(
      ctx,
      { recall: { enabled: false }, ui: { enabled: false } },
      { now: () => current, env, cwd: dir, idSeed: "r18" },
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
      summary: "质量诊断集成测试页面",
      title: "质量诊断集成测试页面",
      targetPageId: "quality-page",
    });
    expect(compiled.ok).toBe(true);
    expect((compiled.data as { committed: boolean }).committed).toBe(true);

    // docId/pageId 必须二选一；非法 pageId 与缺页分别 400 / 404
    const neither = await exec("awiki_read", {});
    expect(neither.ok).toBe(false);
    expect(neither.code).toBe("AW_BAD_REQUEST");
    const both = await exec("awiki_read", { docId, pageId: "quality-page" });
    expect(both.ok).toBe(false);
    expect(both.code).toBe("AW_BAD_REQUEST");
    const badId = await exec("awiki_read", { pageId: "Bad ID!" });
    expect(badId.ok).toBe(false);
    expect(badId.code).toBe("AW_BAD_REQUEST");
    const missing = await exec("awiki_read", { pageId: "no-such-page" });
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe("AW_NOT_FOUND");

    // 证据读取旧行为不变
    const chunkRead = await exec("awiki_read", { docId });
    expect(chunkRead.ok).toBe(true);
    expect((chunkRead.data as { content: string }).content.length).toBeGreaterThan(0);

    // 页面读取：正文 + 四维质量诊断；窗口读取与 nextOffset
    const initial = await exec("awiki_read", { pageId: "quality-page" });
    expect(initial.ok).toBe(true);
    const initialData = initial.data as ReadPageData;
    expect(initialData.pageId).toBe("quality-page");
    expect(initialData.content.length).toBeGreaterThan(0);
    expect(initialData.quality?.dimensions.map((d) => d.key)).toEqual([
      "completeness",
      "traceability",
      "freshness",
      "connectivity",
    ]);
    expect(initialData.quality!.score).toBe(
      initialData.quality!.dimensions.reduce((sum, d) => sum + d.score, 0),
    );
    expect(initial.text).toContain(`质量：${initialData.quality!.grade} 级`);
    const win = await exec("awiki_read", { pageId: "quality-page", offset: 0, length: 5 });
    expect(win.ok).toBe(true);
    const winData = win.data as ReadPageData;
    expect(winData.length).toBe(5);
    expect(winData.truncated).toBe(true);
    expect(winData.nextOffset).toBe(5);
    expect(initialData.content.startsWith(winData.content)).toBe(true);
    const outOfRange = await exec("awiki_read", { pageId: "quality-page", offset: 999999 });
    expect(outOfRange.ok).toBe(false);
    expect(outOfRange.code).toBe("AW_NOT_FOUND");

    // 诊断 → 修复：先更新为缺章节弱正文，再补齐标准章节，分数提升且缺失章节建议消失
    const toWeak = await exec("awiki_lifecycle", {
      action: "update",
      pageId: "quality-page",
      content: WEAK_BODY,
    });
    expect(toWeak.ok).toBe(true);
    expect((toWeak.data as { committed: boolean }).committed).toBe(true);
    const weakRead = await exec("awiki_read", { pageId: "quality-page" });
    expect(weakRead.ok).toBe(true);
    const weakQuality = (weakRead.data as ReadPageData).quality!;
    expect(weakQuality.hints.map((h) => h.code)).toContain("missing_sections");
    const toImproved = await exec("awiki_lifecycle", {
      action: "update",
      pageId: "quality-page",
      content: IMPROVED_BODY,
    });
    expect(toImproved.ok).toBe(true);
    const improvedRead = await exec("awiki_read", { pageId: "quality-page" });
    expect(improvedRead.ok).toBe(true);
    const improvedQuality = (improvedRead.data as ReadPageData).quality!;
    expect(improvedQuality.score).toBeGreaterThan(weakQuality.score);
    expect(improvedQuality.hints.map((h) => h.code)).not.toContain("missing_sections");
    expect(improvedRead.text).toContain("质量：");

    // 归档后仍可只读，但不再输出质量诊断；恢复后诊断回归
    const archived = await exec("awiki_lifecycle", { action: "archive", pageId: "quality-page" });
    expect(archived.ok).toBe(true);
    const archivedRead = await exec("awiki_read", { pageId: "quality-page" });
    expect(archivedRead.ok).toBe(true);
    const archivedData = archivedRead.data as ReadPageData;
    expect(archivedData.archived).toBe(true);
    expect(archivedData.quality).toBeUndefined();
    expect("quality" in archivedData).toBe(false);
    expect(archivedRead.text).toContain("已归档");
    expect(archivedRead.text).toContain("awiki_lifecycle(action=restore)");
    const restored = await exec("awiki_lifecycle", { action: "restore", pageId: "quality-page" });
    expect(restored.ok).toBe(true);
    const restoredRead = await exec("awiki_read", { pageId: "quality-page" });
    expect((restoredRead.data as ReadPageData).quality?.grade).toMatch(/^[A-D]$/);
  });
});
