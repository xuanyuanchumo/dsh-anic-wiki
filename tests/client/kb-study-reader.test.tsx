// @vitest-environment jsdom
/**
 * 知识库学习阅读器客户端测试：文档清单分页、文档分块阅读、要点总结/复习题/提问显式调用宿主模型、
 * 错误降级与无写入/审批/删除入口。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import { defaultKnowledgeBaseSummaries } from "../../src/shared/knowledge-bases";
import type {
  KnowledgeBaseDetailDto,
  KnowledgeBaseDocumentDetailDto,
  StatusDto,
} from "../../src/shared/dto";

afterEach(() => cleanup());

const DOC_A = "aaaaaaaaaaaaaaaa";
const DOC_B = "bbbbbbbbbbbbbbbb";

const statusDto: StatusDto = {
  version: "0.3.0",
  host: {
    version: "0.3.0-rc.4",
    caps: { available: 12, total: 13, missing: ["sessionRecords"] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 8, chunks: 8 },
  compilation: { vault: "fs", pages: 0, proposalsPending: 0 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 10, failed: 0 },
  lastRecall: null,
  degraded: [],
  ui: { enabled: true, reason: "" },
  knowledgeBases: defaultKnowledgeBaseSummaries().map((kb) =>
    kb.id === "general" ? { ...kb, documents: 25, pages: 0 } : kb,
  ),
  knowledgeBaseConfig: { defaultWrite: "general", recallScope: [] },
};

function kbDetail(page = 1, docPage = 1): KnowledgeBaseDetailDto {
  const summary = defaultKnowledgeBaseSummaries().find((kb) => kb.id === "general")!;
  const docs =
    docPage === 1
      ? [
          {
            docId: DOC_A,
            sourceName: "Java 平台与运行机制",
            chunkCount: 4,
            importedAt: "2026-12-21T00:00:00Z",
            sourceType: "offline" as const,
          },
          {
            docId: DOC_B,
            sourceName: "DSH 插件结构与生命周期",
            chunkCount: 2,
            importedAt: "2026-12-21T00:00:00Z",
            sourceType: "offline" as const,
          },
        ]
      : [
          {
            docId: DOC_B,
            sourceName: "DSH 插件结构与生命周期",
            chunkCount: 2,
            importedAt: "2026-12-21T00:00:00Z",
            sourceType: "offline" as const,
          },
        ];
  return {
    kb: { ...summary, documents: 25, pages: 0 },
    isDefaultWrite: true,
    inRecallScope: true,
    recallScopeAll: true,
    pages: [],
    documents: docs,
    truncated: true,
    pagination: {
      pages: { page: 1, pageSize: 20, total: 0, totalPages: 1, hasPrev: false, hasNext: false },
      documents: {
        page: docPage,
        pageSize: 20,
        total: 25,
        totalPages: 2,
        hasPrev: docPage > 1,
        hasNext: docPage < 2,
      },
    },
    degraded: [],
  };
}

function docDetail(page = 1): KnowledgeBaseDocumentDetailDto {
  return {
    kbId: "general",
    docId: DOC_A,
    title: "Java 平台与运行机制",
    sourceName: "Java 平台与运行机制",
    sourceType: "offline",
    sourceLabel: "内置离线 · docs.oracle.com《Java 平台与运行机制》 · 整理于 2026-12-21",
    importedAt: "2026-12-21T00:00:00Z",
    chunkCount: 4,
    totalChars: 1200,
    chunks:
      page === 1
        ? [
            {
              chunkId: 1,
              ordinal: 0,
              headingPath: "核心组成",
              content:
                "## 核心组成\n\n- JDK 包含 javac 与运行时\n- JVM 执行字节码\n\n<script>alert(1)</script>\n\n[危险](javascript:alert(1)) [官方](https://dev.java/learn/)",
            },
          ]
        : [
            {
              chunkId: 2,
              ordinal: 1,
              headingPath: "运行机制",
              content: "## 运行机制\n\n第二页片段内容",
            },
          ],
    pagination: {
      page,
      pageSize: 3,
      total: 4,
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

describe("knowledge base study reader and host model assistant", () => {
  it("paginates documents, reads chunk pages and invokes host model only on explicit action", async () => {
    const calls: Array<{ url: string; method: string; body?: unknown; headers?: unknown }> = [];
    let studyFail = false;
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body, headers: init?.headers });
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/kb/document")) {
        const u = new URL(url, "http://localhost");
        return json(docDetail(Number(u.searchParams.get("page") ?? "1")));
      }
      if (url.includes("/kb/study")) {
        if (studyFail) return json({ error: "llm_unavailable" }, 503);
        return json({
          targetType: body.targetType,
          kbId: "general",
          targetId: DOC_A,
          title: "Java 平台与运行机制",
          action: body.action,
          content: "## 模型结果\n\n- 要点一\n\n<script>window.pwned=1</script>",
          provider: "deepseek",
          model: "deepseek-chat",
          generatedAt: "2026-12-21T08:00:00.000Z",
          notice: "AI 生成内容，仅供学习参考；请结合原文核验。",
          degraded: [],
        });
      }
      if (url.includes("/kb?")) {
        const u = new URL(url, "http://localhost");
        return json(kbDetail(1, Number(u.searchParams.get("docPage") ?? "1")));
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("tab", { name: "知识库" }));
    await screen.findByText("Java 平台与运行机制");

    // 初始仅加载清单，不发起模型调用
    expect(calls.some((call) => call.url.includes("/kb/study"))).toBe(false);
    expect(screen.getByText("第 1 / 2 页 · 共 25 篇")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "文档清单分页下一页" }));
    await waitFor(() =>
      expect(
        calls.some((call) => call.url.includes("/kb?") && call.url.includes("docPage=2")),
      ).toBe(true),
    );
    fireEvent.click(screen.getByRole("button", { name: "文档清单分页上一页" }));
    await screen.findByText("第 1 / 2 页 · 共 25 篇");

    fireEvent.click(screen.getByRole("button", { name: "查看文档 Java 平台与运行机制" }));
    const reader = await screen.findByRole("region", { name: "文档内容" });
    expect((await within(reader).findAllByText("核心组成")).length).toBeGreaterThan(0);
    expect(within(reader).getByText(/包含 javac 与运行时/)).toBeTruthy();
    expect(within(reader).getByText(/内置离线 · docs\.oracle\.com/)).toBeTruthy();
    expect(within(reader).getByText("内置离线")).toBeTruthy();
    expect(reader.querySelector("script")).toBeNull();
    expect(reader.querySelector("a[href^='javascript']")).toBeNull();
    expect(reader.querySelector("a[href='https://dev.java/learn/']")).toBeTruthy();
    expect(reader.textContent).not.toContain("sourcePath");
    expect(reader.textContent).not.toContain("/secret");

    fireEvent.click(within(reader).getByRole("button", { name: "下一部分文档" }));
    await waitFor(() =>
      expect(
        calls.some((call) => call.url.includes("/kb/document") && call.url.includes("page=2")),
      ).toBe(true),
    );
    expect(await within(reader).findByText(/第二页片段内容/)).toBeTruthy();

    fireEvent.click(within(reader).getByRole("button", { name: "要点总结" }));
    const result = await within(reader).findByRole("region", { name: "宿主模型生成结果" });
    expect(within(result).getByText(/deepseek \/ deepseek-chat/)).toBeTruthy();
    expect(within(result).getByText("模型结果")).toBeTruthy();
    expect(within(result).getByText(/AI 生成内容，仅供学习参考/)).toBeTruthy();
    expect(result.querySelector("script")).toBeNull();
    const studyCalls = calls.filter((call) => call.url.includes("/kb/study"));
    expect(studyCalls).toHaveLength(1);
    expect(studyCalls[0]).toMatchObject({
      method: "POST",
      body: { targetType: "document", kbId: "general", docId: DOC_A, action: "summary" },
      headers: expect.objectContaining({ "x-anic-wiki-request": "1" }),
    });

    fireEvent.click(within(reader).getByRole("button", { name: "生成复习题" }));
    await waitFor(() =>
      expect(calls.filter((call) => call.url.includes("/kb/study"))).toHaveLength(2),
    );
    expect(calls.filter((call) => call.url.includes("/kb/study"))[1]?.body).toMatchObject({
      action: "quiz",
    });

    const input = within(reader).getByLabelText("就当前内容提问");
    fireEvent.change(input, { target: { value: "虚拟线程适合什么场景？" } });
    fireEvent.click(within(reader).getByRole("button", { name: "提问" }));
    await waitFor(() =>
      expect(calls.filter((call) => call.url.includes("/kb/study"))).toHaveLength(3),
    );
    expect(calls.filter((call) => call.url.includes("/kb/study"))[2]?.body).toEqual({
      targetType: "document",
      kbId: "general",
      docId: DOC_A,
      action: "explain",
      question: "虚拟线程适合什么场景？",
    });

    // 503 降级：显示可读错误 + 重试，不写入/不暴露内部细节；之前结果仍在
    studyFail = true;
    fireEvent.click(within(reader).getByRole("button", { name: "生成复习题" }));
    expect(await within(reader).findByText(/错误 AW_LLM_UNAVAILABLE/)).toBeTruthy();
    expect(within(reader).getByText(/在 Anic Wiki 设置中选择本项目模型/)).toBeTruthy();
    const buttons = within(reader)
      .getAllByRole("button")
      .map((b) => b.textContent?.trim() || "");
    expect(buttons.some((label) => /删除|审批|写入知识库/.test(label))).toBe(false);
  });
});
