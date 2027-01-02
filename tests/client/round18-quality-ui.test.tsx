// @vitest-environment jsdom
/**
 * 第十八轮（v0.18.0）FR-90 前端只读 UI：页面质量诊断卡片（等级/四维得分/薄弱维度/改进建议）、
 * 归档页与旧 Host 缺省 quality 时整块隐藏、无写入控件。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import { defaultKnowledgeBaseSummaries } from "../../src/shared/knowledge-bases";
import type {
  KnowledgeBaseDetailDto,
  KnowledgeBasePageDetailDto,
  KnowledgeBasePageQualityDto,
  StatusDto,
} from "../../src/shared/dto";

afterEach(() => cleanup());

const statusDto: StatusDto = {
  version: "0.20.0",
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
        pageId: "quality-page",
        title: "质量待改进页面",
        type: "concept",
        summary: "摘要",
        updated: "2027-01-01T10:00:00Z",
        sources: 1,
      },
      {
        pageId: "archived-page",
        title: "已归档页面",
        type: "concept",
        summary: "归档摘要",
        updated: "2027-01-01T10:00:00Z",
        sources: 1,
        archived: true,
      },
    ],
    documents: [],
    truncated: false,
    degraded: [],
  };
}

const quality: KnowledgeBasePageQualityDto = {
  score: 58,
  grade: "C",
  weak: ["completeness", "traceability"],
  dimensions: [
    { key: "completeness", score: 18, max: 40 },
    { key: "traceability", score: 15, max: 25 },
    { key: "freshness", score: 20, max: 20 },
    { key: "connectivity", score: 5, max: 15 },
  ],
  hints: [
    {
      dimension: "completeness",
      code: "missing_sections",
      text: "补充章节：Related Pages、Related Sources",
    },
    {
      dimension: "traceability",
      code: "single_trace",
      text: "再补充 1 条可追溯来源以获得完整可追溯分",
    },
  ],
};

function pageDetail(pageId: string): KnowledgeBasePageDetailDto {
  const archived = pageId === "archived-page";
  return {
    kbId: "general",
    pageId,
    title: archived ? "已归档页面" : "质量待改进页面",
    type: "concept",
    summary: archived ? "归档摘要" : "摘要",
    tags: [],
    aliases: [],
    updated: "2027-01-01T10:00:00Z",
    sources: [],
    body: "## Key Facts\n\n- 正文段落\n",
    bodyTruncated: false,
    degraded: [],
    ...(archived ? { archived: true } : { quality }),
  };
}

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

describe("round 18 page quality read-only UI", () => {
  it("renders quality diagnosis card with dimensions and hints, hidden for archived pages", async () => {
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
    await screen.findByText("质量待改进页面");

    fireEvent.click(screen.getByRole("button", { name: "查看页面 质量待改进页面" }));
    const panel = await screen.findByRole("region", { name: "页面内容" });
    const card = await within(panel).findByRole("region", { name: "页面质量诊断" });
    expect(within(card).getByText("C 级 · 58/100")).toBeTruthy();
    expect(within(card).getByText("薄弱：完整性、可追溯性")).toBeTruthy();
    expect(within(card).getByText("完整性 18/40")).toBeTruthy();
    expect(within(card).getByText("可追溯性 15/25")).toBeTruthy();
    expect(within(card).getByText("时效性 20/20")).toBeTruthy();
    expect(within(card).getByText("连通性 5/15")).toBeTruthy();
    expect(within(card).getByText("补充章节：Related Pages、Related Sources")).toBeTruthy();
    expect(within(card).getByText("再补充 1 条可追溯来源以获得完整可追溯分")).toBeTruthy();
    expect(
      within(card).getByText(
        "可在对话中调用 awiki_lifecycle（action=update）修订对应字段，经审批后生效。",
      ),
    ).toBeTruthy();
    expect(within(card).queryAllByRole("button")).toHaveLength(0);
    expect(panel.textContent).not.toContain("提交审批");

    fireEvent.click(screen.getByRole("button", { name: "查看页面 已归档页面" }));
    const archivedPanel = await screen.findByRole("region", { name: "页面内容" });
    await within(archivedPanel).findByText(/本页已归档/);
    expect(within(archivedPanel).queryByRole("region", { name: "页面质量诊断" })).toBeNull();
  });
});
