/**
 * 第十七轮（v0.16.0）集成测试：FR-88 页面归档/恢复/更新经审批闭环（含待审去重与 awiki_proposal 重放），
 * FR-89 awiki_search 默认附带 Wiki 页面命中与 includePages=false 退化。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createRuntime } from "../../src/host/runtime";
import { handles, makeFakeCtx, makeTemp, resetRuntimeHarness, sampleDoc } from "./runtime-helpers";

afterEach(resetRuntimeHarness);

interface PageItem {
  pageId: string;
  title: string;
  archived?: boolean;
}

describe("round 17 lifecycle + unified search integration", () => {
  it("archives, restores, updates pages via approval and keeps retrieval consistent", async () => {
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
      { now: () => current, env, cwd: dir, idSeed: "r17" },
    );
    handles.push(handle);
    const { runtime } = handle;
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
      summary: "生命周期测试页面说明",
      title: "生命周期测试页面",
      targetPageId: "lifecycle-page",
    });
    expect(compiled.ok).toBe(true);
    expect((compiled.data as { committed: boolean }).committed).toBe(true);

    // FR-89：awiki_search 默认附带 Wiki 页面命中；includePages=false 退化为纯证据检索
    const unified = await exec("awiki_search", { query: "生命周期测试页面", topK: 5 });
    expect(unified.ok).toBe(true);
    expect((unified.data as { pages: PageItem[] }).pages.map((p) => p.pageId)).toContain(
      "lifecycle-page",
    );
    expect(unified.text).toContain("相关 Wiki 页面");
    expect(unified.text).toContain("[[lifecycle-page]]");
    const evidenceOnly = await exec("awiki_search", {
      query: "生命周期测试页面",
      topK: 5,
      includePages: false,
    });
    expect(evidenceOnly.ok).toBe(true);
    expect((evidenceOnly.data as Record<string, unknown>).pages).toBeUndefined();
    expect(evidenceOnly.text).not.toContain("相关 Wiki 页面");

    // 归档：经审批提交，页面进入 archived（软删除）
    current = new Date("2027-01-02T08:01:00.000Z");
    const archived = await exec("awiki_lifecycle", {
      action: "archive",
      pageId: "lifecycle-page",
    });
    expect(archived.ok).toBe(true);
    expect((archived.data as { committed: boolean }).committed).toBe(true);
    expect(archived.text).toContain("归档页面 lifecycle-page");
    expect((await runtime.wiki.getPage("lifecycle-page"))?.archived).toBe(true);

    // 归档后：Wiki 检索/统一检索/记忆检索均不再返回；memory_save 与 update 被拒绝
    const unifiedAfter = await exec("awiki_search", { query: "生命周期测试页面", topK: 5 });
    expect(
      (unifiedAfter.data as { pages: PageItem[] }).pages.some((p) => p.pageId === "lifecycle-page"),
    ).toBe(false);
    const memoryAfter = await exec("awiki_memory_search", { query: "生命周期测试页面", topK: 5 });
    expect(
      (memoryAfter.data as { items: PageItem[] }).items.some((i) => i.pageId === "lifecycle-page"),
    ).toBe(false);
    const appendBlocked = await exec("awiki_memory_save", {
      content: "归档页不应被追加。",
      target: "page",
      pageId: "lifecycle-page",
    });
    expect(appendBlocked.ok).toBe(false);
    expect(appendBlocked.code).toBe("AW_BAD_REQUEST");
    expect(appendBlocked.fix).toContain("awiki_lifecycle");
    const updateBlocked = await exec("awiki_lifecycle", {
      action: "update",
      pageId: "lifecycle-page",
      title: "不该生效",
    });
    expect(updateBlocked.ok).toBe(false);
    expect(updateBlocked.code).toBe("AW_BAD_REQUEST");
    const archiveAgain = await exec("awiki_lifecycle", {
      action: "archive",
      pageId: "lifecycle-page",
    });
    expect(archiveAgain.ok).toBe(true);
    expect((archiveAgain.data as { status: string; deduplicated: boolean }).status).toBe("noop");
    expect((archiveAgain.data as { deduplicated: boolean }).deduplicated).toBe(true);

    // 恢复：重新进入检索与记忆检索
    current = new Date("2027-01-02T08:02:00.000Z");
    const restored = await exec("awiki_lifecycle", {
      action: "restore",
      pageId: "lifecycle-page",
    });
    expect(restored.ok).toBe(true);
    expect((await runtime.wiki.getPage("lifecycle-page"))?.archived).toBeUndefined();
    const memoryRestored = await exec("awiki_memory_search", {
      query: "生命周期测试页面",
      topK: 5,
    });
    expect(
      (memoryRestored.data as { items: PageItem[] }).items.some(
        (i) => i.pageId === "lifecycle-page",
      ),
    ).toBe(true);

    // 更新：标题/摘要/标签/别名/正文替换，其余元数据（来源等）保留
    current = new Date("2027-01-02T08:03:00.000Z");
    const updated = await exec("awiki_lifecycle", {
      action: "update",
      pageId: "lifecycle-page",
      title: "生命周期测试页面·修订",
      summary: "修订后的摘要",
      tags: ["生命周期", "测试"],
      aliases: ["lifecycle-alias"],
      content:
        "## Key Facts\n\n- 修订后的正文内容\n\n## Related Pages\n\n- （无）\n\n## Related Sources\n\n- （无）\n",
    });
    expect(updated.ok).toBe(true);
    const revised = await runtime.wiki.getPage("lifecycle-page");
    expect(revised?.title).toBe("生命周期测试页面·修订");
    expect(revised?.summary).toBe("修订后的摘要");
    expect(revised?.tags).toEqual(["生命周期", "测试"]);
    expect(revised?.aliases).toEqual(["lifecycle-alias"]);
    expect(revised?.body).toContain("修订后的正文内容");
    expect(revised?.sources.length).toBeGreaterThan(0);
    const emptyUpdate = await exec("awiki_lifecycle", {
      action: "update",
      pageId: "lifecycle-page",
    });
    expect(emptyUpdate.ok).toBe(false);
    expect(emptyUpdate.code).toBe("AW_BAD_REQUEST");
    const missing = await exec("awiki_lifecycle", { action: "archive", pageId: "no-such-page" });
    expect(missing.ok).toBe(false);
    expect(missing.code).toBe("AW_NOT_FOUND");

    // 待审通道：审批不可用时保留 pending，重复调用去重；随后 awiki_proposal 重放提交
    current = new Date("2027-01-02T08:04:00.000Z");
    state.approvalDecision = null;
    const pending = await exec("awiki_lifecycle", {
      action: "archive",
      pageId: "lifecycle-page",
    });
    expect(pending.ok).toBe(false);
    expect(pending.code).toBe("NOT_APPROVED");
    const pendingData = pending.data as { proposalId: string; status: string };
    expect(["pending", "unavailable"]).toContain(pendingData.status);
    const dup = await exec("awiki_lifecycle", { action: "archive", pageId: "lifecycle-page" });
    expect(dup.ok).toBe(false);
    expect((dup.data as { deduplicated: boolean }).deduplicated).toBe(true);
    expect((await runtime.wiki.getPage("lifecycle-page"))?.archived).toBeUndefined();
    state.approvalDecision = "approved";
    const replay = await exec("awiki_proposal", { proposalId: pendingData.proposalId });
    expect(replay.ok).toBe(true);
    expect((await runtime.wiki.getPage("lifecycle-page"))?.archived).toBe(true);
  });
});
