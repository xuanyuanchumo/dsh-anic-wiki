// @vitest-environment jsdom
/**
 * 第二十轮（v0.20.0）统一检索前端闭环：页面类型筛选、请求透传、空结果范围提示、
 * Wiki 命中适用性提示与查询上下文（语言/版本/时点）展示。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import type { KnowledgeBaseSummaryDto, SearchResultDto, StatusDto } from "../../src/shared/dto";

afterEach(() => cleanup());

const generalKb: KnowledgeBaseSummaryDto = {
  id: "general",
  kind: "general",
  label: "通用知识库",
  description: "跨项目可复用的稳定事实。",
  builtin: true,
  captureMode: "proposal",
  documents: 1,
  pages: 1,
};

const statusDto: StatusDto = {
  version: "0.20.0",
  host: {
    version: "0.3.0-rc.4",
    caps: { available: 12, total: 13, missing: ["sessionRecords"] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 1, chunks: 1 },
  compilation: { vault: "fs", pages: 1, proposalsPending: 0 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 13, failed: 0 },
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

const evidenceItem = {
  docId: "d-search",
  chunkId: 0,
  score: 0.8,
  headingPath: "# 并发",
  snippet: "并发与虚拟线程",
  offsets: { start: 0, end: 8 },
  kbId: "general",
};

describe("round 20 search page-type and applicability UI", () => {
  it("filters by pageType, shows applicability hints and query context", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      urls.push(url);
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/search")) {
        const parsed = new URL(url, "http://localhost");
        const pageType = parsed.searchParams.get("pageType");
        if (pageType === "concept") {
          return json({
            items: [],
            truncated: false,
            degradedReasons: [],
            wikiItems: [],
            wikiTotal: 0,
            pagination: { page: 1, pageSize: 5, hasPrev: false, hasNext: false },
          } satisfies SearchResultDto);
        }
        const withMismatch = pageType === null;
        const body: SearchResultDto = {
          items: [evidenceItem],
          truncated: false,
          degradedReasons: [],
          wikiItems: [
            {
              pageId: "java21-skill",
              title: "Java 21 并发技能",
              type: "skill",
              summary: "并发与虚拟线程技能说明",
              score: 0.92,
              kbId: "general",
              appliesTo: { language: "java", versionRange: ">=21" },
              ...(withMismatch
                ? {
                    applicabilityMismatch: true,
                    applicabilityReasons: ["version 17 ∉ >=21"],
                  }
                : {}),
            },
          ],
          wikiTotal: 1,
          ...(withMismatch
            ? {
                wikiQueryContext: { language: "java", version: "17" },
                wikiAsOf: "2026-06-01T00:00:00.000Z",
              }
            : { wikiQueryContext: { language: "java", version: "17" } }),
          pagination: { page: 1, pageSize: 5, hasPrev: false, hasNext: false },
        };
        return json(body);
      }
      return json({ items: [], truncated: false, degraded: [] });
    });

    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));

    const typeSelect = screen.getByLabelText("页面类型") as HTMLSelectElement;
    expect(Array.from(typeSelect.options).map((o) => o.value)).toEqual([
      "all",
      "entity",
      "concept",
      "comparison",
      "skill",
      "project",
      "query",
      "daily",
      "other",
    ]);
    expect(typeSelect.value).toBe("all");

    fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "并发 虚拟线程" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await screen.findByText("适用性提示：version 17 ∉ >=21");
    expect(
      screen.getByText(/查询上下文：语言 java · 版本 17 · 时点 2026-06-01T00:00:00.000Z/),
    ).toBeTruthy();
    expect(urls.filter((u) => u.includes("/search")).at(-1)).not.toContain("pageType=");

    fireEvent.change(typeSelect, { target: { value: "skill" } });
    await waitFor(() =>
      expect(urls.some((u) => u.includes("/search") && u.includes("pageType=skill"))).toBe(true),
    );
    expect(await screen.findByText("页面类型：技能")).toBeTruthy();
    expect(screen.queryByText(/适用性提示：/)).toBeNull();
    expect(screen.getByText("Java 21 并发技能")).toBeTruthy();

    fireEvent.change(typeSelect, { target: { value: "concept" } });
    await waitFor(() =>
      expect(urls.some((u) => u.includes("/search") && u.includes("pageType=concept"))).toBe(true),
    );
    expect(await screen.findByText("当前页面类型：概念。")).toBeTruthy();
    expect(screen.getByText(/没有匹配的页面或证据片段/)).toBeTruthy();
  });
});
