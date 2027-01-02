/**
 * 第二十轮（v0.19.0）集成测试 FR-92：统一检索过滤与适用性闭环。
 * 覆盖：awiki_search 的 pageType/asOf/上下文过滤、适用性软降权标注与不可入选中立清单；
 * 显式上下文/时点在 JSON 与文本中回显；非法参数拒绝；Web GET /search 透传与稳定错误码。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createRuntime } from "../../src/host/runtime";
import { callRoute, handles, makeFakeCtx, makeTemp, resetRuntimeHarness } from "./runtime-helpers";

afterEach(resetRuntimeHarness);

const DOC = [
  "# 并发与虚拟线程",
  "",
  "## 适用说明",
  "",
  "并发与虚拟线程是 Java 17 和 Java 21 的核心能力；本文档用于对比不同版本的并发实践与虚拟线程使用方式。",
  "",
  "## 检索关键词",
  "",
  "并发 虚拟线程 适用性 版本 上下文",
].join("\n");

interface SearchPagesData {
  pages: Array<{
    pageId: string;
    title: string;
    type: string;
    kbId?: string;
    appliesTo?: { language?: string; versionRange?: string };
    applicabilityMismatch?: boolean;
    applicabilityReasons?: string[];
  }>;
  pagesTotal: number;
  pageType?: string;
  asOf?: string;
  queryContext?: { language?: string; version?: string; environment?: string };
  ineligiblePageIds?: string[];
}

interface WebSearchDto {
  wikiItems?: Array<{
    pageId: string;
    title: string;
    type: string;
    appliesTo?: { language?: string; versionRange?: string };
    applicabilityMismatch?: boolean;
    applicabilityReasons?: string[];
  }>;
  wikiQueryContext?: { language?: string; version?: string };
  wikiAsOf?: string;
  wikiIneligiblePageIds?: string[];
  pagination?: { page: number; hasNext: boolean };
}

describe("round 20 unified search filter integration", () => {
  it("filters pages by type/asOf/context, surfaces mismatch and forwards Web filters", async () => {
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
      { recall: { enabled: false }, ui: { enabled: true } },
      { now: () => current, env, cwd: dir, idSeed: "r20" },
    );
    handles.push(handle);
    const exec = async (name: string, args: unknown = {}) =>
      state.tools.get(name)!.execute(args, {}, {});

    const docPath = path.join(dir, "search.md");
    await fs.writeFile(docPath, DOC, "utf8");
    const imported = await exec("awiki_import", { path: docPath });
    expect(imported.ok).toBe(true);
    const docId = (imported.data as { docId: string }).docId;

    const pages: Array<{
      id: string;
      title: string;
      type: "skill" | "concept";
      appliesTo: { language: string; versionRange?: string };
      validFrom: string;
      validUntil?: string;
    }> = [
      {
        id: "java17-skill",
        title: "Java 17 并发技能",
        type: "skill",
        appliesTo: { language: "Java", versionRange: ">=17 <18" },
        validFrom: "2026-01-01",
        validUntil: "2030-01-01",
      },
      {
        id: "java21-concept",
        title: "Java 21 并发概念",
        type: "concept",
        appliesTo: { language: "Java", versionRange: ">=21" },
        validFrom: "2026-01-01",
      },
      {
        id: "legacy-concept",
        title: "旧版并发说明",
        type: "concept",
        appliesTo: { language: "Java" },
        validFrom: "2020-01-01",
        validUntil: "2025-12-31",
      },
      {
        id: "future-concept",
        title: "未来并发说明",
        type: "concept",
        appliesTo: { language: "Java" },
        validFrom: "2027-06-01",
      },
    ];
    for (const page of pages) {
      const compiled = await exec("awiki_compile", {
        docId,
        chunkIds: [0],
        type: page.type,
        title: page.title,
        summary: `${page.title} 并发 虚拟线程 适用性说明`,
        targetPageId: page.id,
      });
      expect(compiled.ok).toBe(true);
      const updated = await exec("awiki_lifecycle", {
        action: "update",
        pageId: page.id,
        appliesTo: page.appliesTo,
        validFrom: page.validFrom,
        ...(page.validUntil ? { validUntil: page.validUntil } : {}),
      });
      expect(updated.ok).toBe(true);
    }

    // 工具：pageType=concept + version=17 + asOf=2026-06-01 → 只余 java21-concept，并标注版本不匹配
    const concept = await exec("awiki_search", {
      query: "并发 虚拟线程",
      pageType: "concept",
      language: "java",
      version: "17",
      asOf: "2026-06-01",
    });
    expect(concept.ok).toBe(true);
    const data = concept.data as SearchPagesData;
    expect(data.pagesTotal).toBe(1);
    expect(data.pages.map((p) => p.pageId)).toEqual(["java21-concept"]);
    expect(data.pages[0]!.kbId).toBe("general");
    expect(data.pages[0]!.appliesTo).toEqual({ language: "java", versionRange: ">=21" });
    expect(data.pages[0]!.applicabilityMismatch).toBe(true);
    expect(data.pages[0]!.applicabilityReasons?.length).toBeGreaterThan(0);
    expect(data.pageType).toBe("concept");
    expect(data.asOf).toBe("2026-06-01T00:00:00.000Z");
    expect(data.queryContext).toEqual({ language: "java", version: "17" });
    expect(data.ineligiblePageIds).toEqual(
      expect.arrayContaining(["legacy-concept", "future-concept"]),
    );
    expect(concept.text).toContain("适用性提示");
    expect(concept.text).toContain(
      "查询上下文：language=java，version=17，asOf=2026-06-01T00:00:00.000Z",
    );

    // 工具：pageType=skill + java 17 命中技能页，无适用性提示
    const skill = await exec("awiki_search", {
      query: "并发 虚拟线程",
      pageType: "skill",
      language: "java",
      version: "17",
    });
    expect(skill.ok).toBe(true);
    const skillData = skill.data as SearchPagesData;
    expect(skillData.pages.map((p) => p.pageId)).toEqual(["java17-skill"]);
    expect(skillData.pages[0]!.applicabilityMismatch).toBeUndefined();
    expect(skill.text).not.toContain("适用性提示");

    // 非法工具参数一律 AW_BAD_REQUEST
    for (const bad of [{ pageType: "bogus" }, { asOf: "2026-13-40" }, { version: "latest" }]) {
      const rejected = await exec("awiki_search", { query: "并发", ...bad });
      expect(rejected.ok).toBe(false);
      expect(rejected.code).toBe("AW_BAD_REQUEST");
    }

    // Web GET /search：透传过滤并返回上下文/时点/不可入选清单/适用性标记
    const route = state.routes[0]!;
    const headers = { host: "localhost:3080" };
    const q = encodeURIComponent("并发 虚拟线程");
    const res = await callRoute(route, {
      method: "GET",
      url: `/api/anic-wiki/search?q=${q}&pageType=concept&language=java&version=17&asOf=2026-06-01&limit=5`,
      headers,
    });
    expect(res.status).toBe(200);
    const dto = JSON.parse(res.body) as WebSearchDto;
    expect(dto.wikiItems?.map((it) => it.pageId)).toEqual(["java21-concept"]);
    expect(dto.wikiItems?.[0]?.appliesTo).toEqual({ language: "java", versionRange: ">=21" });
    expect(dto.wikiItems?.[0]?.applicabilityMismatch).toBe(true);
    expect(dto.wikiItems?.[0]?.applicabilityReasons?.length).toBeGreaterThan(0);
    expect(dto.wikiQueryContext).toEqual({ language: "java", version: "17" });
    expect(dto.wikiAsOf).toBe("2026-06-01T00:00:00.000Z");
    expect(dto.wikiIneligiblePageIds).toEqual(
      expect.arrayContaining(["legacy-concept", "future-concept"]),
    );

    // includePages=false 保持旧形状：不返回页面键，显式过滤仍校验并回显
    const evidenceOnly = await exec("awiki_search", {
      query: "并发 虚拟线程",
      includePages: false,
      pageType: "concept",
    });
    expect(evidenceOnly.ok).toBe(true);
    const eo = evidenceOnly.data as Record<string, unknown>;
    expect(eo.pages).toBeUndefined();
    expect(eo.pagesTotal).toBeUndefined();
    expect(eo.pagesTruncated).toBeUndefined();
    expect(eo.ineligiblePageIds).toBeUndefined();
    expect(eo.pageType).toBe("concept");
    expect(evidenceOnly.text).not.toContain("相关 Wiki 页面");

    // Web 路由：非法过滤统一 400 invalid_filter
    for (const badQuery of [
      "pageType=bogus",
      "asOf=not-a-date",
      "version=latest",
      `language=${"x".repeat(40)}`,
    ]) {
      const bad = await callRoute(route, {
        method: "GET",
        url: `/api/anic-wiki/search?q=${q}&${badQuery}`,
        headers,
      });
      expect(bad.status).toBe(400);
      expect(JSON.parse(bad.body)).toEqual({ error: "invalid_filter" });
    }

    // 无过滤参数仍走旧调用形态（4 参）保持兼容：状态 200 即可
    const plain = await callRoute(route, {
      method: "GET",
      url: `/api/anic-wiki/search?q=${q}&limit=5`,
      headers,
    });
    expect(plain.status).toBe(200);
    const plainDto = JSON.parse(plain.body) as WebSearchDto;
    expect(plainDto.wikiItems?.some((it) => it.pageId === "java17-skill")).toBe(true);
    expect(plainDto.wikiQueryContext).toBeUndefined();
  });
});
