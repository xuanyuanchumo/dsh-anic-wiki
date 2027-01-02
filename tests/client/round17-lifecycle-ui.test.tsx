// @vitest-environment jsdom
/**
 * 第十七轮（v0.16.0）FR-88 前端只读 UI：清单「已归档」徽章、阅读器归档提示与复制页面引用（[[pageId]]）。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import { defaultKnowledgeBaseSummaries } from "../../src/shared/knowledge-bases";
import type {
  KnowledgeBaseDetailDto,
  KnowledgeBasePageDetailDto,
  StatusDto,
} from "../../src/shared/dto";

afterEach(() => cleanup());

const statusDto: StatusDto = {
  version: "0.16.0",
  host: {
    version: "0.3.0",
    caps: { available: 13, total: 13, missing: [] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 1, chunks: 4 },
  compilation: { vault: "fs", pages: 2, proposalsPending: 0 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 13, failed: 0 },
  lastRecall: null,
  degraded: [],
  ui: { enabled: true, reason: "" },
  knowledgeBases: defaultKnowledgeBaseSummaries(),
  knowledgeBaseConfig: { defaultWrite: "general", recallScope: [] },
};

function kbDetail(): KnowledgeBaseDetailDto {
  const summary = defaultKnowledgeBaseSummaries().find((kb) => kb.id === "general")!;
  return {
    kb: { ...summary, documents: 1, pages: 2 },
    isDefaultWrite: true,
    inRecallScope: true,
    recallScopeAll: true,
    pages: [
      {
        pageId: "archived-page",
        title: "已归档页面",
        type: "concept",
        summary: "归档摘要",
        updated: "2026-12-19T10:00:00Z",
        sources: 1,
        archived: true,
      },
      {
        pageId: "active-page",
        title: "活跃页面",
        type: "concept",
        summary: "活跃摘要",
        updated: "2026-12-20T10:00:00Z",
        sources: 1,
      },
    ],
    documents: [
      {
        docId: "doc-general",
        sourceName: "手册.md",
        chunkCount: 3,
        importedAt: "2026-12-19T08:00:00Z",
      },
    ],
    truncated: false,
    degraded: [],
  };
}

function pageDetail(pageId: string): KnowledgeBasePageDetailDto {
  const archived = pageId === "archived-page";
  return {
    kbId: "general",
    pageId,
    title: archived ? "已归档页面" : "活跃页面",
    type: "concept",
    summary: archived ? "归档摘要" : "活跃摘要",
    tags: [],
    aliases: [],
    updated: "2026-12-20T10:00:00Z",
    sources: [],
    body: "## Key Facts\n\n- 正文段落\n",
    bodyTruncated: false,
    degraded: [],
    ...(archived ? { archived: true } : {}),
  };
}

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

describe("round 17 lifecycle read-only UI", () => {
  it("shows archived badge/notice and copies [[pageId]] reference", async () => {
    const writes: string[] = [];
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void writes.push(text) },
    });
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/kb/page")) {
        const u = new URL(url, "http://localhost");
        return json(pageDetail(u.searchParams.get("pageId")!));
      }
      if (url.includes("/kb?")) return json(kbDetail());
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("tab", { name: "知识库" }));
    await screen.findByText("已归档页面");

    const archivedItem = screen.getByText("已归档页面").closest("li");
    expect(archivedItem).toBeTruthy();
    expect(within(archivedItem!).getByText("已归档")).toBeTruthy();
    const activeItem = screen.getByText("活跃页面").closest("li");
    expect(activeItem).toBeTruthy();
    expect(within(activeItem!).queryByText("已归档")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "查看页面 已归档页面" }));
    const panel = await screen.findByRole("region", { name: "页面内容" });
    expect(await within(panel).findByText(/本页已归档：不参与检索、召回与质量统计/)).toBeTruthy();
    expect(within(panel).getByText("已归档")).toBeTruthy();
    expect(panel.textContent).not.toContain("删除");
    expect(panel.textContent).not.toContain("审批");

    fireEvent.click(within(panel).getByRole("button", { name: "复制页面引用 [[archived-page]]" }));
    expect(await within(panel).findByText("已复制引用")).toBeTruthy();
    expect(writes).toEqual(["[[archived-page]]"]);
  });
});
