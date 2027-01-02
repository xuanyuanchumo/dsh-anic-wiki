// @vitest-environment jsdom
/**
 * 统一知识流转前端回归（v0.14.0）：统一检索页面命中/分页、召回注入直达、提案跨视图联动、
 * 知识库流转链路/分类筛选与编译分页时保留来源选择。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { fireEvent, render, screen } from "@testing-library/react";
import { SearchPanel } from "../../src/client/views/SearchPanel";
import { RecallPanel } from "../../src/client/views/RecallPanel";
import { ProposalsPanel } from "../../src/client/views/ProposalsPanel";
import { CompilePanel } from "../../src/client/views/CompilePanel";
import { KnowledgeBasePanel } from "../../src/client/views/KnowledgeBasePanel";
import type { RecallTraceDto } from "../../src/shared/dto";
import type { CompileOverviewDto } from "../../src/shared/ops-dto";
import { detail, proposals } from "./ops-panels-fixtures";
import { kbDetail } from "./knowledge-settings-fixtures";

const PAGE_SLICE = {
  page: 1,
  pageSize: 20,
  total: 40,
  totalPages: 2,
  hasPrev: false,
  hasNext: true,
};

describe("SearchPanel unified wiki + evidence flow", () => {
  it("renders wiki hits even when evidence is empty and wires page open/pagination", () => {
    const onOpenPage = vi.fn();
    const onPageChange = vi.fn();
    render(
      <SearchPanel
        query="预算"
        onQueryChange={() => undefined}
        limit={3}
        maxResults={10}
        onLimitChange={() => undefined}
        onSubmit={() => undefined}
        loading={false}
        result={{
          items: [],
          truncated: false,
          degradedReasons: [],
          wikiItems: [
            {
              pageId: "budget-policy",
              title: "预算管理",
              type: "concept",
              summary: "预算说明",
              score: 0.9,
              kbId: "general",
            },
          ],
          wikiTotal: 4,
          pagination: { page: 2, pageSize: 3, hasPrev: true, hasNext: true },
        }}
        explainQuery="预算"
        err={null}
        onRetry={() => undefined}
        kbOptions={[{ id: "general", label: "通用知识" }]}
        onOpenPage={onOpenPage}
        onPageChange={onPageChange}
      />,
    );
    expect(screen.getByRole("region", { name: "Wiki 页面命中" }).textContent).toContain(
      "本页 1 条 · 共 4 条命中",
    );
    fireEvent.click(screen.getByRole("button", { name: "打开页面 预算管理" }));
    expect(onOpenPage).toHaveBeenCalledWith("general", "budget-policy");
    fireEvent.click(screen.getByRole("button", { name: "检索证据分页上一页" }));
    expect(onPageChange).toHaveBeenCalledWith(1);
    fireEvent.click(screen.getByRole("button", { name: "检索证据分页下一页" }));
    expect(onPageChange).toHaveBeenCalledWith(3);
  });

  it("keeps the pager and explains an empty later page instead of trapping navigation", () => {
    const onPageChange = vi.fn();
    render(
      <SearchPanel
        query="预算"
        onQueryChange={() => undefined}
        limit={3}
        maxResults={10}
        onLimitChange={() => undefined}
        onSubmit={() => undefined}
        loading={false}
        result={{
          items: [],
          truncated: false,
          degradedReasons: [],
          wikiItems: [],
          wikiTotal: 1,
          pagination: { page: 2, pageSize: 3, hasPrev: true, hasNext: false },
        }}
        explainQuery="预算"
        err={null}
        onRetry={() => undefined}
        onPageChange={onPageChange}
      />,
    );
    expect(screen.getByText("本页没有匹配结果，可返回上一页。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "检索证据分页上一页" }));
    expect(onPageChange).toHaveBeenCalledWith(1);
  });
});

describe("RecallPanel injected metadata navigation", () => {
  it("opens injected page and evidence source with kb attribution", () => {
    const onOpenPage = vi.fn();
    const onOpenSource = vi.fn();
    const recall: RecallTraceDto = {
      items: [
        {
          traceId: "tr-1",
          sessionHash: "s",
          turn: 1,
          route: "both",
          reason: "预算",
          latencyMs: 5,
          tokens: { evidence: 10, wiki: 20, total: 30 },
          droppedIds: [],
          degraded: false,
          createdAt: "2026-12-20T00:00:00.000Z",
          kbScope: ["general"],
          injectedPages: [{ pageId: "budget-policy", kbId: "general" }],
          injectedEvidence: [{ docId: "aaaaaaaaaaaaaaaa", chunkId: 2, kbId: "general" }],
        },
      ],
      pagination: { page: 2, pageSize: 5, total: 6, totalPages: 2, hasPrev: true, hasNext: false },
    };
    render(
      <RecallPanel
        recall={recall}
        err={null}
        loading={false}
        limit={5}
        limitOptions={[5, 10]}
        onLimitChange={() => undefined}
        routeFilter="all"
        onRouteFilterChange={() => undefined}
        kbOptions={[{ id: "general", label: "通用知识" }]}
        onRetry={() => undefined}
        onOpenPage={onOpenPage}
        onOpenSource={onOpenSource}
        onPageChange={() => undefined}
      />,
    );
    expect(screen.getByText(/共 6 条（第 2\/2 页）/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看注入页面 budget-policy" }));
    expect(onOpenPage).toHaveBeenCalledWith("general", "budget-policy");
    fireEvent.click(screen.getByRole("button", { name: "定位注入证据 aaaaaaaaaaaaaaaa#2" }));
    expect(onOpenSource).toHaveBeenCalledWith("general", "aaaaaaaaaaaaaaaa", 2);
  });
});

describe("ProposalsPanel + ProposalDetail cross-view links", () => {
  it("shows paginated pending count, filter-empty state and cross-view detail actions", () => {
    const onOpenPage = vi.fn();
    const onOpenKb = vi.fn();
    const onSearchTitle = vi.fn();
    const onOpenSource = vi.fn();
    const { rerender } = render(
      <ProposalsPanel
        proposals={{
          ...proposals,
          pagination: { ...PAGE_SLICE, pageSize: 2, total: 5, totalPages: 3 },
        }}
        err={null}
        loading={false}
        limit={20}
        limitOptions={[20, 50]}
        onLimitChange={() => undefined}
        statusFilter="all"
        onStatusFilterChange={() => undefined}
        kindFilter="all"
        onKindFilterChange={() => undefined}
        kbOptions={[{ id: "general", label: "通用知识" }]}
        onRetry={() => undefined}
        selectedId="p-abcdef12"
        detail={detail}
        onOpenDetail={() => undefined}
        onCloseDetail={() => undefined}
        onOpenPage={onOpenPage}
        onOpenKb={onOpenKb}
        onSearchTitle={onSearchTitle}
        onOpenSource={onOpenSource}
        onPageChange={() => undefined}
      />,
    );
    expect(screen.getByRole("button", { name: "本页待审（1）" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "打开目标页" }));
    expect(onOpenPage).toHaveBeenCalledWith("general", "deploy-guide");
    fireEvent.click(screen.getByRole("button", { name: "打开知识库" }));
    expect(onOpenKb).toHaveBeenCalledWith("general");
    fireEvent.click(screen.getByRole("button", { name: "按标题检索" }));
    expect(onSearchTitle).toHaveBeenCalledWith("部署指南", "general");
    fireEvent.click(screen.getByRole("button", { name: "定位来源 a#1" }));
    expect(onOpenSource).toHaveBeenCalledWith("general", "a", 1);

    rerender(
      <ProposalsPanel
        proposals={{
          items: [],
          truncated: false,
          degraded: [],
          pagination: {
            page: 1,
            pageSize: 20,
            total: 0,
            totalPages: 1,
            hasPrev: false,
            hasNext: false,
          },
        }}
        err={null}
        loading={false}
        limit={20}
        limitOptions={[20, 50]}
        onLimitChange={() => undefined}
        statusFilter="pending"
        onStatusFilterChange={() => undefined}
        kindFilter="all"
        onKindFilterChange={() => undefined}
        onRetry={() => undefined}
      />,
    );
    expect(screen.getByText("没有符合筛选条件的提案。")).toBeTruthy();
  });
});

describe("KnowledgeBasePanel flow stages and classification filters", () => {
  it("renders flow summary and wires stage/filter actions", () => {
    const onOpenRecall = vi.fn();
    const onOpenCompile = vi.fn();
    const onOpenProposals = vi.fn();
    const onPageTypeChange = vi.fn();
    const onDocTypeChange = vi.fn();
    const base = kbDetail("general");
    const detailDto = {
      ...base,
      kb: { ...base.kb, documents: 5, pages: 5 },
      classification: {
        pagesByType: { concept: 2, skill: 1 },
        documentsBySourceType: { file: 1, web: 2 },
      },
      flow: { documents: 5, chunks: 12, pages: 5, pendingProposals: 2, totalProposals: 4 },
    };
    render(
      <KnowledgeBasePanel
        status={null}
        selectedKbId="general"
        detail={detailDto}
        limit={5}
        limitOptions={[5, 20]}
        loading={false}
        err={null}
        onSelectKb={() => undefined}
        onLimitChange={() => undefined}
        onRetry={() => undefined}
        onSearchKb={() => undefined}
        onOpenRecall={onOpenRecall}
        onOpenCompile={onOpenCompile}
        onOpenProposals={onOpenProposals}
        onPageTypeChange={onPageTypeChange}
        onDocTypeChange={onDocTypeChange}
      />,
    );
    const flow = screen.getByRole("region", { name: "知识流转链路" });
    expect(flow.textContent).toContain("入库 → 检索/召回 → 编译 → 提案治理");
    expect(flow.textContent).toContain("2 条提案待审");
    expect(flow.textContent).toContain("5 文档 · 12 片段");
    fireEvent.click(screen.getByRole("button", { name: "查看召回记录" }));
    expect(onOpenRecall).toHaveBeenCalledWith("general");
    fireEvent.click(screen.getByRole("button", { name: "打开编译" }));
    expect(onOpenCompile).toHaveBeenCalledWith("general");
    fireEvent.click(screen.getByRole("button", { name: "查看提案" }));
    expect(onOpenProposals).toHaveBeenCalledWith("general");
    fireEvent.click(screen.getByRole("button", { name: "概念 2" }));
    expect(onPageTypeChange).toHaveBeenCalledWith("concept");
    fireEvent.click(screen.getByRole("button", { name: "网页 2" }));
    expect(onDocTypeChange).toHaveBeenCalledWith("web");
  });
});

describe("CompilePanel paginated source selection", () => {
  it("keeps a selected source across page navigation and exposes pager", () => {
    const onPreview = vi.fn();
    const onPageChange = vi.fn();
    const overview: CompileOverviewDto = {
      kbId: "general",
      llmEnabled: true,
      documents: [
        { docId: "doc-1", title: "部署手册", kbId: "general", sourceType: "file", chunkCount: 2 },
      ],
      truncated: false,
      recentProposals: [],
      errorBookOpen: 0,
      degraded: [],
      pagination: { ...PAGE_SLICE, pageSize: 1, total: 2, totalPages: 2 },
    };
    const { rerender } = render(
      <CompilePanel
        overview={overview}
        err={null}
        loading={false}
        kb="general"
        kbOptions={[{ id: "general", label: "通用知识" }]}
        onKbChange={() => undefined}
        onRetry={() => undefined}
        preview={null}
        previewErr={null}
        previewLoading={false}
        onPreview={onPreview}
        onClearPreview={() => undefined}
        onPageChange={onPageChange}
      />,
    );
    fireEvent.change(screen.getByRole("combobox", { name: /^来源文档/ }), {
      target: { value: "doc-1" },
    });
    fireEvent.change(screen.getByLabelText(/片段编号/), { target: { value: "0" } });
    fireEvent.click(screen.getByRole("button", { name: "编译来源文档分页下一页" }));
    expect(onPageChange).toHaveBeenCalledWith(2);

    rerender(
      <CompilePanel
        overview={{
          ...overview,
          documents: [
            {
              docId: "doc-2",
              title: "项目手册",
              kbId: "general",
              sourceType: "file",
              chunkCount: 1,
            },
          ],
          pagination: { ...overview.pagination!, page: 2, hasPrev: true, hasNext: false },
        }}
        err={null}
        loading={false}
        kb="general"
        kbOptions={[{ id: "general", label: "通用知识" }]}
        onKbChange={() => undefined}
        onRetry={() => undefined}
        preview={null}
        previewErr={null}
        previewLoading={false}
        onPreview={onPreview}
        onClearPreview={() => undefined}
        onPageChange={onPageChange}
      />,
    );
    const select = screen.getByRole("combobox", { name: /^来源文档/ }) as HTMLSelectElement;
    expect(select.value).toBe("doc-1");
    expect(select.textContent).toContain("已选来源文档（doc-1）");
    fireEvent.click(screen.getByRole("button", { name: "运行只读预览" }));
    expect(onPreview).toHaveBeenCalledWith({ docId: "doc-1", chunkIds: [0] });
  });
});
