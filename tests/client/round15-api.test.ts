/**
 * 客户端 API 与守卫回归（v0.14.0）：统一检索/分类筛选/分页查询参数编码与新增 DTO 字段守卫。
 */
import { describe, expect, it } from "vite-plus/test";
import { createUiApi } from "../../src/client/api";
import { isKnowledgeBaseDetailDto } from "../../src/shared/console-guards";
import { isRecallTraceDto, isSearchResultDto } from "../../src/shared/ui-api";
import { defaultKnowledgeBaseSummaries } from "../../src/shared/knowledge-bases";

const SLICE = { page: 2, pageSize: 2, total: 5, totalPages: 3, hasPrev: true, hasNext: true };

function json(body: unknown): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
}

const SEARCH_OK = {
  items: [],
  truncated: false,
  degradedReasons: [],
  wikiItems: [
    { pageId: "p-1", title: "预算", type: "concept", summary: "说明", score: 0.8, kbId: "general" },
  ],
  wikiTotal: 4,
  pagination: { page: 2, pageSize: 3, hasPrev: true, hasNext: true },
};

const TRACE_OK = {
  items: [
    {
      traceId: "tr-1",
      sessionHash: "s",
      turn: 1,
      route: "wiki",
      reason: "r",
      latencyMs: 1,
      tokens: { evidence: 0, wiki: 1, total: 1 },
      droppedIds: [],
      degraded: false,
      createdAt: "2026-12-20T00:00:00.000Z",
      kbScope: ["general"],
      injectedPages: [{ pageId: "p-1", kbId: "general" }],
      injectedEvidence: [{ docId: "aaaaaaaaaaaaaaaa", chunkId: 0, kbId: "general" }],
    },
  ],
  pagination: SLICE,
};

const PROPOSALS_OK = {
  items: [
    {
      proposalId: "p-1",
      kind: "page",
      targetPageId: "t",
      origin: "compile",
      status: "pending",
      summary: "s",
      createdAt: "2026-12-20T00:00:00.000Z",
      sources: [],
      kbId: "general",
    },
  ],
  truncated: false,
  degraded: [],
  pagination: SLICE,
};

function kbDetailOk() {
  const summary = { ...defaultKnowledgeBaseSummaries().find((kb) => kb.id === "general")! };
  return {
    kb: { ...summary, documents: 1, pages: 1 },
    isDefaultWrite: true,
    inRecallScope: true,
    recallScopeAll: false,
    pages: [],
    documents: [],
    truncated: false,
    pagination: { pages: SLICE, documents: SLICE },
    classification: { pagesByType: { concept: 1 }, documentsBySourceType: { web: 1 } },
    flow: { documents: 1, chunks: 2, pages: 1, pendingProposals: 1, totalProposals: 3 },
    degraded: [],
  };
}

const COMPILE_OK = {
  kbId: "general",
  llmEnabled: false,
  documents: [],
  truncated: false,
  recentProposals: [],
  errorBookOpen: 0,
  degraded: [],
  pagination: SLICE,
};

describe("round15 UI API query parameters and guards", () => {
  it("encodes unified search, filter and pagination query parameters", async () => {
    const urls: string[] = [];
    const api = createUiApi("/api/anic-wiki", (input) => {
      const url = String(input);
      urls.push(url);
      if (url.includes("/search")) return json(SEARCH_OK);
      if (url.includes("/recall")) return json(TRACE_OK);
      if (url.includes("/proposals")) return json(PROPOSALS_OK);
      if (url.includes("/kb")) return json(kbDetailOk());
      if (url.includes("/compile")) return json(COMPILE_OK);
      return Promise.resolve(new Response("{}", { status: 404 }));
    });

    const search = await api.search("预算", 3, undefined, "general", "web", 2);
    expect(search.wikiItems?.[0]?.pageId).toBe("p-1");
    expect(search.wikiTotal).toBe(4);
    expect(urls[0]).toContain("q=");
    expect(urls[0]).toContain("limit=3");
    expect(urls[0]).toContain("kb=general");
    expect(urls[0]).toContain("sourceType=web");
    expect(urls[0]).toContain("page=2");

    const recall = await api.recall(5, undefined, 2, { route: "wiki", kb: "general" });
    expect(recall.items[0]?.injectedPages?.[0]?.pageId).toBe("p-1");
    expect(urls[1]).toContain("page=2");
    expect(urls[1]).toContain("route=wiki");
    expect(urls[1]).toContain("kb=general");
    expect(urls[1]).not.toContain("status=");

    await api.proposals(20, undefined, 2, { status: "pending", kind: "page", kb: "project" });
    expect(urls[2]).toContain("page=2");
    expect(urls[2]).toContain("status=pending");
    expect(urls[2]).toContain("kind=page");
    expect(urls[2]).toContain("kb=project");

    const kb = await api.kb("general", 5, undefined, 2, 3, {
      pageType: "concept",
      documentSourceType: "web",
      keyword: "预算 规则",
    });
    expect(kb.classification?.pagesByType.concept).toBe(1);
    expect(urls[3]).toContain("page=2");
    expect(urls[3]).toContain("docPage=3");
    expect(urls[3]).toContain("pageType=concept");
    expect(urls[3]).toContain("docType=web");
    expect(new URL(urls[3] ?? "", "http://localhost").searchParams.get("q")).toBe("预算 规则");

    const compile = await api.compileOverview("general", undefined, 2, 20);
    expect(compile.pagination?.page).toBe(2);
    expect(urls[4]).toContain("kb=general");
    expect(urls[4]).toContain("page=2");
    expect(urls[4]).toContain("limit=20");
  });

  it("validates new DTO fields and rejects malformed pagination or injection metadata", () => {
    expect(isSearchResultDto(SEARCH_OK)).toBe(true);
    expect(
      isSearchResultDto({
        ...SEARCH_OK,
        wikiItems: [{ pageId: "p", title: "t", type: "skill", summary: "s", score: 1 }],
      }),
    ).toBe(true);
    expect(
      isSearchResultDto({
        ...SEARCH_OK,
        wikiItems: [{ pageId: "p", title: "t", type: "bogus", summary: "s", score: 1 }],
      }),
    ).toBe(false);
    expect(isSearchResultDto({ ...SEARCH_OK, pagination: { page: 0 } })).toBe(false);

    expect(isRecallTraceDto(TRACE_OK)).toBe(true);
    expect(
      isRecallTraceDto({
        ...TRACE_OK,
        items: [{ ...TRACE_OK.items[0], injectedPages: [{ pageId: "p", kbId: 1 }] }],
      }),
    ).toBe(false);
    expect(
      isRecallTraceDto({
        ...TRACE_OK,
        items: [{ ...TRACE_OK.items[0], injectedEvidence: [{ docId: "a", chunkId: "0" }] }],
      }),
    ).toBe(false);
    expect(isRecallTraceDto({ ...TRACE_OK, pagination: { page: 1 } })).toBe(false);

    expect(isKnowledgeBaseDetailDto(kbDetailOk())).toBe(true);
    expect(
      isKnowledgeBaseDetailDto({
        ...kbDetailOk(),
        flow: { documents: 1, chunks: 2, pages: 1, pendingProposals: "x", totalProposals: 3 },
      }),
    ).toBe(false);
  });
});
