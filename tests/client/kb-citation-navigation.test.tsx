// @vitest-environment jsdom
/**
 * v0.8.0 引用闭环客户端测试：检索结果定位原文、正文/来源/学习辅助引用锚点跳转、
 * 文档片段高亮、多轮追问历史回传（受预算裁剪）与引用依据展示。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import { defaultKnowledgeBaseSummaries } from "../../src/shared/knowledge-bases";
import type {
  KnowledgeBaseDetailDto,
  KnowledgeBaseDocumentDetailDto,
  KnowledgeBasePageDetailDto,
  StatusDto,
} from "../../src/shared/dto";

afterEach(() => cleanup());

const DOC_A = "aaaaaaaaaaaaaaaa";
const DOC_B = "bbbbbbbbbbbbbbbb";

const statusDto: StatusDto = {
  version: "0.8.0",
  host: {
    version: "0.3.0-rc.4",
    caps: { available: 12, total: 13, missing: ["sessionRecords"] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 8, chunks: 8 },
  compilation: { vault: "fs", pages: 1, proposalsPending: 0 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 10, failed: 0 },
  lastRecall: null,
  degraded: [],
  ui: { enabled: true, reason: "" },
  knowledgeBases: defaultKnowledgeBaseSummaries(),
  knowledgeBaseConfig: { defaultWrite: "general", recallScope: [] },
};

function kbDetail(): KnowledgeBaseDetailDto {
  const summary = defaultKnowledgeBaseSummaries().find((kb) => kb.id === "general")!;
  return {
    kb: { ...summary, documents: 1, pages: 1 },
    isDefaultWrite: true,
    inRecallScope: true,
    recallScopeAll: true,
    pages: [
      {
        pageId: "budget-page",
        title: "召回预算",
        type: "concept",
        summary: "预算说明",
        updated: "2026-12-19T10:00:00Z",
        sources: 2,
      },
    ],
    documents: [
      {
        docId: DOC_A,
        sourceName: "Java 平台与运行机制",
        chunkCount: 2,
        importedAt: "2026-12-21T00:00:00Z",
        sourceType: "offline",
      },
    ],
    truncated: false,
    pagination: {
      pages: { page: 1, pageSize: 20, total: 1, totalPages: 1, hasPrev: false, hasNext: false },
      documents: {
        page: 1,
        pageSize: 20,
        total: 1,
        totalPages: 1,
        hasPrev: false,
        hasNext: false,
      },
    },
    degraded: [],
  };
}

function pageDetail(): KnowledgeBasePageDetailDto {
  return {
    kbId: "general",
    pageId: "budget-page",
    title: "召回预算",
    type: "concept",
    summary: "预算说明",
    tags: ["预算"],
    aliases: [],
    updated: "2026-12-19T10:00:00Z",
    sources: [`${DOC_A}#0@0123456789abcdef`, `${DOC_B}#1`],
    body: `## Key Facts\n\n- 预算正文第一段 [kb:${DOC_A}#0]`,
    bodyTruncated: false,
    degraded: [],
  };
}

function docDetailFor(u: URL): KnowledgeBaseDocumentDetailDto {
  const chunkParam = u.searchParams.get("chunkId");
  const page =
    chunkParam !== null ? (chunkParam === "2" ? 2 : 1) : Number(u.searchParams.get("page") ?? "1");
  const chunk =
    page === 2
      ? {
          chunkId: 2,
          ordinal: 1,
          headingPath: "运行机制",
          content: "## 运行机制\n\n第二页片段内容",
        }
      : {
          chunkId: chunkParam !== null ? Number(chunkParam) : 1,
          ordinal: 0,
          headingPath: "核心组成",
          content: "## 核心组成\n\n- JVM 执行字节码",
        };
  return {
    kbId: "general",
    docId: DOC_A,
    title: "Java 平台与运行机制",
    sourceName: "Java 平台与运行机制",
    sourceType: "offline",
    sourceLabel: "内置离线 · docs.oracle.com《Java 平台与运行机制》",
    importedAt: "2026-12-21T00:00:00Z",
    chunkCount: 2,
    totalChars: 400,
    chunks: [chunk],
    pagination: {
      page,
      pageSize: 3,
      total: 2,
      totalPages: 2,
      hasPrev: page > 1,
      hasNext: page < 2,
    },
    degraded: [],
  };
}

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

describe("citation navigation and multi-turn study (v0.8.0)", () => {
  it("jumps from a search result to the owning KB document chunk and highlights it", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      urls.push(url);
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/search")) {
        return json({
          items: [
            {
              docId: DOC_B,
              chunkId: 2,
              headingPath: "运行机制",
              snippet: "第二页片段内容",
              score: 0.91,
              offsets: { start: 0, end: 7 },
              kbId: "general",
              sourceType: "offline",
            },
            {
              docId: "cccccccccccccccc",
              chunkId: 0,
              headingPath: "旧 Host",
              snippet: "旧结果缺少 kbId",
              score: 0.5,
              offsets: { start: 0, end: 3 },
            },
          ],
          truncated: false,
          degradedReasons: [],
        });
      }
      if (url.includes("/kb/document")) {
        return json(docDetailFor(new URL(url, "http://localhost")));
      }
      if (url.includes("/kb?")) return json(kbDetail());
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "运行机制" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));

    const withKb = (await screen.findByText(`[kb:${DOC_B}#2]`)).closest("li")!;
    const locate = within(withKb).getByRole("button", { name: `定位原文 [kb:${DOC_B}#2]` });
    const oldHost = screen.getByText("[kb:cccccccccccccccc#0]").closest("li")!;
    expect(within(oldHost).queryByRole("button", { name: /定位原文/ })).toBeNull();

    fireEvent.click(locate);
    const docPanel = await screen.findByRole("region", { name: "文档内容" });
    expect(await within(docPanel).findByText(/第二页片段内容/)).toBeTruthy();
    expect(screen.getByRole("tab", { name: "知识库" }).getAttribute("aria-selected")).toBe("true");
    expect(urls.some((u) => u.includes("/kb/document") && u.includes("chunkId=2"))).toBe(true);
    expect(urls.some((u) => u.includes("/kb?"))).toBe(true);
    const focused = docPanel.querySelector("[data-focused='1']");
    expect(focused).toBeTruthy();
    expect(focused?.getAttribute("data-chunk-id")).toBe("2");
    expect(within(docPanel).getByText("引用定位")).toBeTruthy();
    expect(focused?.textContent).toContain("第二页片段内容");
  });

  it("keeps a bounded in-memory follow-up thread and sends history only on explain", async () => {
    const studyBodies: Array<Record<string, unknown>> = [];
    const urls: string[] = [];
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      urls.push(url);
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/kb/document")) {
        return json(docDetailFor(new URL(url, "http://localhost")));
      }
      if (url.includes("/kb/study")) {
        const body = (typeof init?.body === "string" ? JSON.parse(init.body) : {}) as Record<
          string,
          unknown
        >;
        studyBodies.push(body);
        const round = studyBodies.length;
        return json({
          targetType: body.targetType,
          kbId: "general",
          targetId: DOC_A,
          title: "Java 平台与运行机制",
          action: body.action,
          content:
            round === 1
              ? `第一答 [kb:${DOC_A}#2] 见资料。`
              : round === 2
                ? "第二答，承接追问。"
                : "总结要点一。",
          provider: "deepseek",
          model: "deepseek-chat",
          generatedAt: `2026-12-21T08:00:0${round}.000Z`,
          notice: "AI 生成内容，仅供学习参考；请结合原文核验。",
          degraded: [],
          citations: [{ docId: DOC_A, chunkId: 2, label: "Java 平台与运行机制" }],
          historyUsed: Array.isArray(body.history) ? body.history.length : 0,
        });
      }
      if (url.includes("/kb?")) return json(kbDetail());
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("tab", { name: "知识库" }));
    await screen.findByText("Java 平台与运行机制");
    fireEvent.click(screen.getByRole("button", { name: "查看文档 Java 平台与运行机制" }));
    const reader = await screen.findByRole("region", { name: "文档内容" });
    await within(reader).findByText(/JVM 执行字节码/);

    // 第一问：无历史
    const input = within(reader).getByLabelText("就当前内容提问");
    fireEvent.change(input, { target: { value: "虚拟线程是什么？" } });
    fireEvent.click(within(reader).getByRole("button", { name: "提问" }));
    const firstResult = await within(reader).findByRole("region", { name: "宿主模型生成结果" });
    expect(within(firstResult).getByText(/第一答/)).toBeTruthy();
    expect(studyBodies[0]).toEqual({
      targetType: "document",
      kbId: "general",
      docId: DOC_A,
      action: "explain",
      question: "虚拟线程是什么？",
    });
    // 引用依据与正文内联锚点均可点击定位
    expect(
      within(firstResult).getByRole("button", {
        name: `查看引用依据 1：Java 平台与运行机制（${DOC_A}#2）`,
      }),
    ).toBeTruthy();
    expect(
      within(firstResult).getByRole("button", { name: `定位引用片段 ${DOC_A}#2` }),
    ).toBeTruthy();
    // 本次问答进入内存追问记录，输入框清空
    const thread = await within(reader).findByLabelText("追问记录");
    expect(within(thread).getByText("虚拟线程是什么？")).toBeTruthy();
    expect(within(thread).getByText(/追问记录 · 1 轮/)).toBeTruthy();
    expect((input as HTMLInputElement).value).toBe("");

    // 第二问：携带上一轮问答作为 history
    fireEvent.change(input, { target: { value: "能举个例子吗？" } });
    fireEvent.click(within(reader).getByRole("button", { name: "提问" }));
    await waitFor(() => expect(studyBodies).toHaveLength(2));
    expect(studyBodies[1]).toEqual({
      targetType: "document",
      kbId: "general",
      docId: DOC_A,
      action: "explain",
      question: "能举个例子吗？",
      history: [{ question: "虚拟线程是什么？", answer: `第一答 [kb:${DOC_A}#2] 见资料。` }],
    });
    const secondResult = await within(reader).findByRole("region", { name: "宿主模型生成结果" });
    expect(await within(secondResult).findByText("第二答，承接追问。")).toBeTruthy();
    expect(within(secondResult).getByText("已结合 1 轮追问")).toBeTruthy();
    await waitFor(() =>
      expect(
        within(within(reader).getByLabelText("追问记录")).getByText(/追问记录 · 2 轮/),
      ).toBeTruthy(),
    );

    // 总结不携带历史
    fireEvent.click(within(reader).getByRole("button", { name: "要点总结" }));
    await waitFor(() => expect(studyBodies).toHaveLength(3));
    expect(studyBodies[2]).toEqual({
      targetType: "document",
      kbId: "general",
      docId: DOC_A,
      action: "summary",
    });

    // 清除追问记录
    fireEvent.click(within(reader).getByRole("button", { name: "清除追问记录" }));
    await waitFor(() => expect(within(reader).queryByLabelText("追问记录")).toBeNull());

    // 点击引用依据 → 切到对应文档片段并高亮
    fireEvent.click(
      within(reader).getByRole("button", {
        name: `查看引用依据 1：Java 平台与运行机制（${DOC_A}#2）`,
      }),
    );
    const reloaded = await screen.findByRole("region", { name: "文档内容" });
    expect(await within(reloaded).findByText(/第二页片段内容/)).toBeTruthy();
    expect(urls.filter((u) => u.includes("chunkId=2")).length).toBeGreaterThanOrEqual(1);
    expect(reloaded.querySelector("[data-focused='1']")?.getAttribute("data-chunk-id")).toBe("2");
    expect(within(reloaded).getByText("引用定位")).toBeTruthy();
  });

  it("opens the linked document chunk from page sources and inline citation anchors", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      urls.push(url);
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/kb/page")) return json(pageDetail());
      if (url.includes("/kb/document")) {
        return json(docDetailFor(new URL(url, "http://localhost")));
      }
      if (url.includes("/kb?")) return json(kbDetail());
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("tab", { name: "知识库" }));
    await screen.findByText("召回预算");
    fireEvent.click(screen.getByRole("button", { name: "查看页面 召回预算" }));
    const pagePanel = await screen.findByRole("region", { name: "页面内容" });
    await within(pagePanel).findByText(/预算正文第一段/);

    // 来源引用（docId#chunkId@hash）可点击定位
    const sourceButton = within(pagePanel).getByRole("button", {
      name: `定位来源片段 ${DOC_A}#0@0123456789abcdef`,
    });
    expect(
      within(pagePanel).queryByRole("button", { name: `定位来源片段 ${DOC_B}#1` }),
    ).toBeTruthy();
    fireEvent.click(sourceButton);
    const docPanel = await screen.findByRole("region", { name: "文档内容" });
    expect(await within(docPanel).findByText(/JVM 执行字节码/)).toBeTruthy();
    expect(urls.some((u) => u.includes("/kb/document") && u.includes("chunkId=0"))).toBe(true);
    expect(docPanel.querySelector("[data-focused='1']")?.getAttribute("data-chunk-id")).toBe("0");
    expect(screen.queryByRole("region", { name: "页面内容" })).toBeNull();

    // 正文内联引用锚点 [kb:docId#chunkId] 可点击定位
    fireEvent.click(screen.getByRole("button", { name: "查看页面 召回预算" }));
    const reopened = await screen.findByRole("region", { name: "页面内容" });
    const inlineCite = await within(reopened).findByRole("button", {
      name: `定位引用片段 ${DOC_A}#0`,
    });
    fireEvent.click(inlineCite);
    const docPanel2 = await screen.findByRole("region", { name: "文档内容" });
    expect(await within(docPanel2).findByText(/JVM 执行字节码/)).toBeTruthy();
    expect(docPanel2.querySelector("[data-focused='1']")?.getAttribute("data-chunk-id")).toBe("0");
  });
});
