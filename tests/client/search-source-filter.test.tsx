// @vitest-environment jsdom
/**
 * 来源类型化前端闭环测试：检索来源类型筛选、结果来源标签/来源范围、空结果来源提示、
 * 知识库文档清单来源徽标。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import type {
  KnowledgeBaseDetailDto,
  KnowledgeBaseSummaryDto,
  SearchResultDto,
  StatusDto,
} from "../../src/shared/dto";

afterEach(() => cleanup());

const generalKb: KnowledgeBaseSummaryDto = {
  id: "general",
  kind: "general",
  label: "通用知识库",
  description: "跨项目可复用的稳定事实。",
  builtin: true,
  captureMode: "proposal",
  documents: 2,
  pages: 0,
};

const statusDto: StatusDto = {
  version: "0.2.9",
  host: {
    version: "0.3.0-rc.4",
    caps: { available: 12, total: 13, missing: ["sessionRecords"] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 2, chunks: 3 },
  compilation: { vault: "fs", pages: 0, proposalsPending: 0 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 10, failed: 0 },
  lastRecall: null,
  degraded: [],
  ui: { enabled: true, reason: "" },
  knowledgeBases: [generalKb],
};

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

describe("search source-type filter and labels", () => {
  it("filters by sourceType, shows source scope and labels results", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      urls.push(url);
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/search")) {
        if (url.includes("sourceType=session_review")) {
          return json({
            items: [],
            truncated: false,
            degradedReasons: [],
          } satisfies SearchResultDto);
        }
        const body: SearchResultDto = {
          items: [
            {
              docId: "d-web",
              chunkId: 0,
              score: 0.91,
              headingPath: "# 网页章节",
              snippet: "网页证据 指南",
              offsets: { start: 0, end: 8 },
              sourceType: "web",
              sourceMeta: { siteDomain: "docs.example.com", pageTitle: "官方指南" },
            },
          ],
          truncated: false,
          degradedReasons: [],
        };
        return json(body);
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    const { container } = render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));

    const sourceSelect = screen.getByLabelText("来源类型") as HTMLSelectElement;
    expect(Array.from(sourceSelect.options).map((o) => o.value)).toEqual([
      "all",
      "file",
      "web",
      "workspace_scan",
      "session_review",
      "offline",
      "pack",
    ]);
    fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "证据" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await screen.findByText("返回 1 条结果");
    expect(urls.filter((u) => u.includes("/search")).at(-1)).not.toContain("sourceType=");
    expect(screen.getByText("来源范围：全部来源")).toBeTruthy();
    const row = screen.getByText("[kb:d-web#0]").closest("li") as HTMLElement;
    expect(row.textContent).toContain("网页");
    expect(row.textContent).toContain("来源：网页 docs.example.com《官方指南》");

    fireEvent.change(sourceSelect, { target: { value: "web" } });
    await waitFor(() =>
      expect(urls.some((u) => u.includes("/search") && u.includes("sourceType=web"))).toBe(true),
    );
    expect(await screen.findByText("来源范围：网页")).toBeTruthy();
    expect(screen.getByText("返回 1 条结果")).toBeTruthy();

    fireEvent.change(sourceSelect, { target: { value: "session_review" } });
    await screen.findByText("当前来源范围：会话复盘。");
    expect(screen.getByText(/没有匹配的证据片段/)).toBeTruthy();
    expect(urls.filter((u) => u.includes("/search")).at(-1)).toContain("sourceType=session_review");

    fireEvent.change(sourceSelect, { target: { value: "all" } });
    await waitFor(() =>
      expect(urls.filter((u) => u.includes("/search")).at(-1)).not.toContain("sourceType="),
    );
    expect(await screen.findByText("来源范围：全部来源")).toBeTruthy();
    expect(container.querySelectorAll("svg[aria-hidden='true']").length).toBeGreaterThan(0);
  });

  it("shows document source badges in the knowledge-base document list", async () => {
    const detail: KnowledgeBaseDetailDto = {
      kb: { ...generalKb, documents: 2, pages: 0 },
      isDefaultWrite: true,
      inRecallScope: true,
      recallScopeAll: true,
      pages: [],
      documents: [
        {
          docId: "doc-web",
          sourceName: "官方指南",
          chunkCount: 3,
          importedAt: "2026-12-20T08:00:00.000Z",
          sourceType: "web",
        },
        {
          docId: "doc-scan",
          sourceName: "demo 基线",
          chunkCount: 1,
          importedAt: "2026-12-20T08:00:00.000Z",
          sourceType: "workspace_scan",
        },
        {
          docId: "doc-file",
          sourceName: "notes.md",
          chunkCount: 2,
          importedAt: "2026-12-19T08:00:00.000Z",
        },
      ],
      truncated: false,
      degraded: [],
    };
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/kb")) return json(detail);
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("tab", { name: "知识库" }));
    await screen.findByText("官方指南");
    expect(screen.getByText("网页 · 3 片段")).toBeTruthy();
    expect(screen.getByText("工作区基线 · 1 片段")).toBeTruthy();
    expect(screen.getByText("本地文件 · 2 片段")).toBeTruthy();
  });
});
