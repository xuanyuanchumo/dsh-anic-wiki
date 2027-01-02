// @vitest-environment jsdom
/**
 * 第二十一轮（v0.20.0）FR-93 检索上下文前端闭环：
 * 语言/版本/环境/时点输入透传、清除上下文重跑、范围切换保留上下文、无命中上下文回显与 invalid_filter 友好错误。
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
    version: "0.4.0-rc.2",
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

function lastSearchUrl(urls: string[]): URL {
  const found = urls.filter((u) => u.includes("/search")).at(-1);
  if (!found) throw new Error("no /search request captured");
  return new URL(found, "http://localhost");
}

describe("round 21 search context UI", () => {
  it("applies context inputs, preserves them across scope switches, and clears them", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      urls.push(url);
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/search")) {
        const parsed = new URL(url, "http://localhost");
        const pageType = parsed.searchParams.get("pageType");
        const hasContext = parsed.searchParams.has("language");
        if (pageType === "concept") {
          return json({
            items: [],
            truncated: false,
            degradedReasons: [],
            wikiItems: [],
            wikiTotal: 0,
            ...(hasContext ? { wikiQueryContext: { language: "java", environment: "prod" } } : {}),
            pagination: { page: 1, pageSize: 5, hasPrev: false, hasNext: false },
          } satisfies SearchResultDto);
        }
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
              ...(hasContext
                ? {
                    applicabilityMismatch: true,
                    applicabilityReasons: ["version 21 ∉ >=22"],
                  }
                : {}),
            },
          ],
          wikiTotal: 1,
          ...(hasContext
            ? {
                wikiQueryContext: {
                  language: "java",
                  version: "21",
                  environment: "prod",
                },
                wikiAsOf: "2026-06-01T00:00:00.000Z",
              }
            : {}),
          pagination: { page: 1, pageSize: 5, hasPrev: false, hasNext: false },
        };
        return json(body);
      }
      return json({ items: [], truncated: false, degraded: [] });
    });

    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    fireEvent.click(screen.getByText("适用性上下文（可选）"));

    fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "并发 虚拟线程" } });
    fireEvent.change(screen.getByLabelText("查询上下文-语言"), { target: { value: "java" } });
    fireEvent.change(screen.getByLabelText("查询上下文-版本"), { target: { value: "21" } });
    fireEvent.change(screen.getByLabelText("查询上下文-环境"), { target: { value: "prod " } });
    fireEvent.change(screen.getByLabelText("查询上下文-时点"), { target: { value: "2026-06-01" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));

    await screen.findByText("适用性提示：version 21 ∉ >=22");
    let searchUrl = lastSearchUrl(urls);
    expect(searchUrl.searchParams.get("language")).toBe("java");
    expect(searchUrl.searchParams.get("version")).toBe("21");
    expect(searchUrl.searchParams.get("environment")).toBe("prod");
    expect(searchUrl.searchParams.get("asOf")).toBe("2026-06-01");
    expect(
      screen.getByText(
        /查询上下文：语言 java · 版本 21 · 环境 prod · 时点 2026-06-01T00:00:00.000Z/,
      ),
    ).toBeTruthy();

    fireEvent.change(screen.getByLabelText("页面类型"), { target: { value: "skill" } });
    await waitFor(() => {
      const latest = lastSearchUrl(urls);
      expect(latest.searchParams.get("pageType")).toBe("skill");
      expect(latest.searchParams.get("language")).toBe("java");
      expect(latest.searchParams.get("version")).toBe("21");
      expect(latest.searchParams.get("asOf")).toBe("2026-06-01");
    });

    fireEvent.click(screen.getByRole("button", { name: "清除上下文" }));
    await waitFor(() => {
      const latest = lastSearchUrl(urls);
      expect(latest.searchParams.get("pageType")).toBe("skill");
      expect(latest.searchParams.has("language")).toBe(false);
      expect(latest.searchParams.has("version")).toBe(false);
      expect(latest.searchParams.has("environment")).toBe(false);
      expect(latest.searchParams.has("asOf")).toBe(false);
    });
    expect((screen.getByLabelText("查询上下文-语言") as HTMLInputElement).value).toBe("");
    expect(screen.getByText("适用性上下文（可选）")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("查询上下文-语言"), { target: { value: "java" } });
    fireEvent.change(screen.getByLabelText("查询上下文-环境"), { target: { value: "prod" } });
    fireEvent.change(screen.getByLabelText("页面类型"), { target: { value: "concept" } });
    await waitFor(() => {
      const latest = lastSearchUrl(urls);
      expect(latest.searchParams.get("pageType")).toBe("concept");
      expect(latest.searchParams.get("language")).toBe("java");
    });
    expect(
      await screen.findByText("查询上下文：语言 java · 环境 prod（仅作用于 Wiki 页面命中）"),
    ).toBeTruthy();
  });

  it("surfaces invalid_filter as an actionable search error", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/search")) return json({ error: "invalid_filter" }, 400);
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    fireEvent.click(screen.getByText("适用性上下文（可选）"));
    fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "并发" } });
    fireEvent.change(screen.getByLabelText("查询上下文-版本"), { target: { value: "latest" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    expect(await screen.findByText(/检索筛选条件无效/)).toBeTruthy();
    expect(screen.getByText(/版本号（如 17 或 21.0）/)).toBeTruthy();
  });
});
