// @vitest-environment node
/**
 * 页面↔文档双向引用与清单关键词过滤回归（v0.15.0，FR-86/FR-87）。
 * 覆盖：共享纯函数、页面反链/文档关联页面投影、关键词多词 AND 与独立分页、/kb?q 路由校验。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { getKnowledgeBaseDetail, getKnowledgeBasePageDetail } from "../../src/host/console-kb";
import { getKnowledgeBaseDocumentDetail } from "../../src/host/console-kb-documents";
import { createUiHandler } from "../../src/host/web-routes";
import { extractWikiLinkPageIds, parseWikiLinkToken } from "../../src/shared/wiki-links";
import {
  pageReferencesDocument,
  sourceRefersToDocument,
} from "../../src/shared/document-page-links";
import {
  KB_LIST_QUERY_MAX_CHARS,
  matchesKbListKeyword,
  normalizeKbListKeyword,
} from "../../src/shared/kb-list-filter";
import { expectConsoleError, hexId, makeDeps } from "./kb-study-harness";

describe("shared wiki links and document/page references", () => {
  it("parses aliases and ignores links inside code fences or inline code", () => {
    expect(parseWikiLinkToken("[[target-page|  预算   规则 ]]")).toEqual({
      pageId: "target-page",
      label: "预算 规则",
    });
    expect(parseWikiLinkToken("[[target-page|]]")).toEqual({
      pageId: "target-page",
      label: "target-page",
    });
    expect(parseWikiLinkToken("[[Bad Target]]")).toBeNull();
    const md = "见 [[a|甲]] 与 [[b]]，`[[inline]]`\n```\n[[fenced]]\n```\n[[a|重复]]";
    expect(extractWikiLinkPageIds(md)).toEqual(["a", "b"]);
  });

  it("matches docId anchors, legacy object sources and relative paths", () => {
    const docId = hexId(1);
    expect(sourceRefersToDocument(`${docId}#3@abc`, docId)).toBe(true);
    expect(sourceRefersToDocument("./samples/说明.md", docId, "/repo/samples/说明.md")).toBe(true);
    expect(sourceRefersToDocument("samples/说明.md", docId, undefined, "说明.md")).toBe(true);
    expect(sourceRefersToDocument("other.md", docId, "/repo/samples/说明.md")).toBe(false);
    expect(pageReferencesDocument([{ docId }], docId)).toBe(true);
    expect(pageReferencesDocument([docId], docId)).toBe(true);
    expect(pageReferencesDocument("bad", docId)).toBe(false);
  });

  it("normalizes list keywords and requires all tokens as case-insensitive substrings", () => {
    expect(normalizeKbListKeyword("  预算   Rule  ")).toBe("预算 Rule");
    expect(normalizeKbListKeyword("x".repeat(200))).toHaveLength(KB_LIST_QUERY_MAX_CHARS);
    expect(matchesKbListKeyword(["召回预算", "concept", "概念"], "预算 概念")).toBe(true);
    expect(matchesKbListKeyword(["召回预算", "concept", "概念"], "CONCEPT")).toBe(true);
    expect(matchesKbListKeyword(["召回预算", "concept", "概念"], "预算 缺失")).toBe(false);
  });
});

describe("knowledge base backlinks and related pages", () => {
  const pages = [
    {
      pageId: "target",
      title: "目标页",
      type: "concept",
      kbId: "general",
      sources: [],
      body: "目标页正文",
    },
    {
      pageId: "source-b",
      title: "来源乙",
      type: "skill",
      kbId: "general",
      sources: [hexId(1)],
      body: "参见 [[target|目标别名]] 与 [[target]]，但代码 `[[inline-only]]` 不算。",
    },
    {
      pageId: "source-a",
      title: "来源甲",
      type: "concept",
      kbId: "general",
      sources: ["samples/说明.md"],
      body: "```\n[[target]]\n```",
    },
    {
      pageId: "source-c",
      title: "来源丙",
      type: "concept",
      kbId: "general",
      sources: [{ docId: hexId(1) }],
      body: "另一处引用 [[target]]",
    },
    {
      pageId: "foreign",
      title: "外库页面",
      type: "concept",
      kbId: "project",
      sources: [hexId(1)],
      body: "[[target]]",
    },
  ];
  const fakeDeps = () => {
    const { kbDeps, docs } = makeDeps();
    const customDocs = docs.map((doc, index) =>
      index === 0 ? { ...doc, sourcePath: "/repo/samples/说明.md", sourceName: "说明.md" } : doc,
    );
    const wiki = {
      kind: "fs",
      listPages: vi.fn(async () => pages),
      getPage: vi.fn(async (pageId: string) => pages.find((page) => page.pageId === pageId)),
    };
    return {
      ...kbDeps,
      wiki,
      index: {
        ...kbDeps.index,
        getDocument: vi.fn(async (id: string) => customDocs.find((doc) => doc.docId === id)),
        listChunks: vi.fn(async () => [
          {
            chunkId: 1,
            docId: hexId(1),
            ordinal: 0,
            headingPath: "章节",
            content: "片段正文",
            start: 0,
            end: 4,
          },
        ]),
      },
    } as unknown as typeof kbDeps;
  };

  it("returns only same-kb pages whose body links to the target, excluding code and self", async () => {
    const detail = await getKnowledgeBasePageDetail(fakeDeps(), "general", "target");
    expect(detail.backlinks?.map((item) => item.pageId)).toEqual(["source-b", "source-c"]);
    expect(detail.backlinks?.[0]).toEqual({ pageId: "source-b", title: "来源乙", type: "skill" });
    expect(JSON.stringify(detail)).not.toContain("sourcePath");
  });

  it("degrades backlinks to an empty array when wiki listing fails", async () => {
    const deps = fakeDeps();
    deps.wiki.listPages = vi.fn(async () => Promise.reject(new Error("boom")));
    const detail = await getKnowledgeBasePageDetail(deps, "general", "target");
    expect(detail.backlinks).toEqual([]);
    expect(detail.pageId).toBe("target");
  });

  it("projects related pages referencing the document by anchor, legacy id, or relative path", async () => {
    const detail = await getKnowledgeBaseDocumentDetail(fakeDeps(), "general", hexId(1), 1, 20);
    expect(detail.relatedPages?.map((item) => item.pageId)).toEqual([
      "source-a",
      "source-b",
      "source-c",
    ]);
    expect(detail.relatedPages?.[0]).toEqual({
      pageId: "source-a",
      title: "来源甲",
      type: "concept",
    });
    expect(JSON.stringify(detail)).not.toContain("/repo/samples");
  });
});

describe("knowledge base list keyword filter and route", () => {
  it("filters pages and documents with AND tokens while keeping classification/flow full", async () => {
    const { kbDeps } = makeDeps();
    const detail = await getKnowledgeBaseDetail(kbDeps, "general", 5, 1, 1, { keyword: "概念" });
    expect(detail.pagination?.pages.total).toBe(23);
    expect(detail.pagination?.pages.totalPages).toBe(5);
    expect(detail.pages).toHaveLength(5);
    expect(detail.pagination?.documents.total).toBe(0);

    const byTitle = await getKnowledgeBaseDetail(kbDeps, "general", 5, 1, 1, {
      keyword: "页面 10 概念",
    });
    expect(byTitle.pagination?.pages.total).toBe(1);
    expect(byTitle.pages.map((page) => page.pageId)).toEqual(["page-10"]);
    expect(byTitle.classification?.pagesByType.concept).toBe(23);
    expect(byTitle.flow?.pages).toBe(23);

    const offline = await getKnowledgeBaseDetail(kbDeps, "general", 5, 1, 1, { keyword: "离线" });
    expect(offline.pagination?.documents.total).toBe(12);
    expect(offline.documents.every((doc) => doc.sourceType === "offline")).toBe(true);

    const combined = await getKnowledgeBaseDetail(kbDeps, "general", 5, 1, 1, {
      pageType: "skill",
      keyword: "概念",
    });
    expect(combined.pages).toHaveLength(0);
    expect(combined.pagination?.pages.total).toBe(0);
    expect(combined.pagination?.documents.total).toBe(0);

    const none = await getKnowledgeBaseDetail(kbDeps, "general", 5, 1, 1, { keyword: "不存在词" });
    expect(none.truncated).toBe(false);
    expect(none.pagination?.pages.total).toBe(0);
    expect(none.pagination?.documents.total).toBe(0);
  });

  it("parses q in /kb route, rejects overlong q and omits empty filters", async () => {
    const kb = vi.fn(async () => ({ kb: { id: "general" } }) as never);
    const handler = createUiHandler({ kb } as never, () => true, "/api/anic-wiki");
    const server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as AddressInfo).port;
    try {
      const base = `http://127.0.0.1:${port}/api/anic-wiki/kb?kb=general&pageType=concept&q=${encodeURIComponent("  页面   1  ")}&page=2`;
      const res = await fetch(base);
      expect(res.status).toBe(200);
      expect(kb).toHaveBeenCalledWith("general", 20, 2, 1, {
        pageType: "concept",
        keyword: "页面 1",
      });

      kb.mockClear();
      const empty = await fetch(
        `http://127.0.0.1:${port}/api/anic-wiki/kb?kb=general&q=${encodeURIComponent("   ")}`,
      );
      expect(empty.status).toBe(200);
      expect(kb).toHaveBeenCalledWith("general", 20, 1, 1);

      const tooLong = await fetch(
        `http://127.0.0.1:${port}/api/anic-wiki/kb?kb=general&q=${"a".repeat(KB_LIST_QUERY_MAX_CHARS + 1)}`,
      );
      expect(tooLong.status).toBe(400);
      expect(await tooLong.json()).toEqual({ error: "invalid_filter" });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("still rejects invalid page ids in page detail", async () => {
    const { kbDeps } = makeDeps();
    await expectConsoleError(
      () => getKnowledgeBasePageDetail(kbDeps, "general", "BAD ID"),
      "invalid_page_id",
      400,
    );
  });
});
