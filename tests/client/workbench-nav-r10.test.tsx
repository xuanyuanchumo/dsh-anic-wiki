// @vitest-environment jsdom
/**
 * 第十轮（FR-72）工作台导航闭环回归：
 * 1) 面板内直达动作（状态页→检索/知识库）切页签后焦点移入新面板；
 * 2) 自定义知识库下线后，召回/提案筛选与编译知识库选择自动回退（不再停留 unknown_kb）；
 * 3) 知识包启停/重导入成功后静默刷新状态快照；
 * 4) 再次点击“正在查看”的页面/文档会收起阅读器（而不是无效 no-op）。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import { createUiApi } from "../../src/client/api";
import { useOps } from "../../src/client/use-ops";
import { defaultKnowledgeBaseSummaries } from "../../src/shared/knowledge-bases";
import type {
  KnowledgeBaseDetailDto,
  KnowledgeBaseSummaryDto,
  ProposalDto,
  RecallTraceDto,
  StatusDto,
} from "../../src/shared/dto";

afterEach(() => cleanup());

const OPS_KB: KnowledgeBaseSummaryDto = {
  id: "ops",
  kind: "custom",
  label: "运维库",
  description: "值班与发布流程。",
  builtin: false,
  captureMode: "off",
  documents: 1,
  pages: 0,
};

function statusDto(includeOps = true): StatusDto {
  return {
    version: "0.12.0",
    host: { version: "0.3.0-rc.4", caps: { available: 12, total: 13, missing: [] }, degraded: [] },
    evidence: { backend: "sqlite-fts5", documents: 2, chunks: 4 },
    compilation: { vault: "fs", pages: 1, proposalsPending: 0 },
    observability: { enabled: true, retentionDays: 30 },
    tools: { registered: 10, failed: 0 },
    lastRecall: null,
    degraded: [],
    ui: { enabled: true, reason: "" },
    knowledgeBases: includeOps
      ? [...defaultKnowledgeBaseSummaries(), OPS_KB]
      : defaultKnowledgeBaseSummaries(),
    knowledgeBaseConfig: { defaultWrite: "general", recallScope: [] },
  };
}

function kbDetail(kbId: string): KnowledgeBaseDetailDto {
  const summaries = [...defaultKnowledgeBaseSummaries(), OPS_KB];
  const summary = summaries.find((kb) => kb.id === kbId) ?? summaries[0]!;
  return {
    kb: { ...summary, documents: 1, pages: 1 },
    isDefaultWrite: kbId === "general",
    inRecallScope: true,
    recallScopeAll: true,
    pages: [
      {
        pageId: "budget-page",
        title: "召回预算",
        type: "concept",
        summary: "预算说明",
        updated: "2026-12-19T10:00:00Z",
        sources: 0,
      },
    ],
    documents: [
      {
        docId: "aaaaaaaaaaaaaaaa",
        sourceName: "Java 平台与运行机制",
        chunkCount: 1,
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

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

function panelOf(tabName: string): HTMLElement | null {
  const tab = screen.getByRole("tab", { name: tabName });
  return document.getElementById(tab.getAttribute("aria-controls") ?? "");
}

describe("workbench navigation closure (FR-72)", () => {
  it("moves focus into the target tabpanel for in-panel shortcut navigation", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto());
      if (url.includes("/kb?")) {
        const kb = new URL(url, "http://localhost").searchParams.get("kb") ?? "general";
        return json(kbDetail(kb));
      }
      if (url.includes("/search"))
        return json({ items: [], truncated: false, degradedReasons: [] });
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");

    // 状态页知识库卡片 → 检索页签：焦点落入检索面板
    fireEvent.click(screen.getByRole("button", { name: "在经验知识库中检索" }));
    expect(screen.getByRole("tab", { name: "检索" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(panelOf("检索"));
    expect((screen.getByLabelText("知识库范围") as HTMLSelectElement).value).toBe("experience");

    // 状态页知识库卡片 → 知识库页签：焦点落入知识库面板
    fireEvent.click(screen.getByRole("tab", { name: "状态" }));
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("button", { name: "查看通用知识库知识库详情" }));
    expect(screen.getByRole("tab", { name: "知识库" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(panelOf("知识库"));
    await screen.findByText("召回预算");
  });

  it("clears stale KB filters and compile selection after a custom KB is removed", async () => {
    let removed = false;
    const urls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      urls.push(url);
      if (url.includes("/status")) return json(statusDto(!removed));
      if (url.includes("/kb?")) return json(kbDetail("general"));
      if (url.includes("/recall")) {
        const body: RecallTraceDto = {
          items: [
            {
              traceId: "tr-ops",
              sessionHash: "abcdef1234567890",
              turn: 1,
              route: "evidence",
              reason: "限定范围",
              latencyMs: 8,
              tokens: { evidence: 40, wiki: 0, total: 40 },
              droppedIds: [],
              degraded: false,
              createdAt: "2026-12-27T08:00:00.000Z",
              kbScope: ["ops"],
            },
          ],
        };
        return json(body);
      }
      if (url.includes("/proposals")) {
        const body: ProposalDto = {
          items: [
            {
              proposalId: "prop-ops",
              kind: "page",
              targetPageId: "ops-page",
              origin: "compile",
              status: "pending",
              summary: "运维提案",
              createdAt: "2026-12-27T08:01:00.000Z",
              sources: [],
              kbId: "ops",
            },
          ],
          truncated: false,
          degraded: [],
        };
        return json(body);
      }
      if (url.includes("/compile") && !url.includes("/compile/preview")) {
        if (url.includes("kb=ops")) return json({ error: "unknown_kb" }, 400);
        return json({
          kbId: "general",
          llmEnabled: false,
          documents: [],
          truncated: false,
          recentProposals: [],
          errorBookOpen: 0,
          degraded: [],
        });
      }
      return json({ items: [], truncated: false, degraded: [] });
    });

    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");

    // 先在召回/提案/编译三个页签都选中自定义知识库 ops
    fireEvent.click(screen.getByRole("tab", { name: "召回" }));
    await screen.findByText("知识库范围：ops");
    fireEvent.change(screen.getByLabelText("按知识库筛选召回"), { target: { value: "ops" } });
    expect(screen.getByText("知识库范围：ops")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "提案" }));
    await screen.findByText("prop-ops");
    fireEvent.change(screen.getByLabelText("按知识库筛选提案"), { target: { value: "ops" } });
    expect(screen.getByText("prop-ops")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "编译" }));
    await screen.findByText("编译概览 · general");
    fireEvent.change(screen.getByLabelText("编译知识库"), { target: { value: "ops" } });
    await screen.findByText(/未知的知识库/);

    // 模拟设置页移除自定义知识库 ops 后状态刷新
    removed = true;
    fireEvent.click(screen.getByRole("tab", { name: "状态" }));
    await screen.findByText("知识库分型");
    const mark = urls.length;
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    await screen.findByText("共 3 个知识库 · 支持配置扩展");

    fireEvent.click(screen.getByRole("tab", { name: "召回" }));
    expect((screen.getByLabelText("按知识库筛选召回") as HTMLSelectElement).value).toBe("all");
    expect(screen.getByText("知识库范围：ops")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "提案" }));
    expect((screen.getByLabelText("按知识库筛选提案") as HTMLSelectElement).value).toBe("all");
    expect(await screen.findByText("prop-ops")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "编译" }));
    await screen.findByText("编译概览 · general");
    expect((screen.getByLabelText("编译知识库") as HTMLSelectElement).value).toBe("");
    expect(screen.queryByText(/未知的知识库/)).toBeNull();
    // 回退后必须用默认知识库重新拉取概览（不再带 kb=ops）
    await waitFor(() =>
      expect(urls.slice(mark).some((u) => /\/compile(\?|$)/.test(u) && !u.includes("kb=ops"))).toBe(
        true,
      ),
    );
  });

  it("collapses the reader when clicking the currently viewed page or document again", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto());
      if (url.includes("/kb?")) return json(kbDetail("general"));
      if (url.includes("/kb/document")) {
        return json({
          kbId: "general",
          docId: "aaaaaaaaaaaaaaaa",
          title: "Java 平台与运行机制",
          sourceName: "Java 平台与运行机制",
          sourceType: "offline",
          sourceLabel: "内置离线 · Java 平台与运行机制",
          importedAt: "2026-12-21T00:00:00Z",
          chunkCount: 1,
          totalChars: 40,
          chunks: [{ chunkId: 0, ordinal: 0, headingPath: "核心组成", content: "JVM 执行字节码" }],
          pagination: {
            page: 1,
            pageSize: 3,
            total: 1,
            totalPages: 1,
            hasPrev: false,
            hasNext: false,
          },
          degraded: [],
        });
      }
      if (url.includes("/kb/page")) {
        return json({
          kbId: "general",
          pageId: "budget-page",
          title: "召回预算",
          type: "concept",
          summary: "预算说明",
          tags: [],
          aliases: [],
          updated: "2026-12-19T10:00:00Z",
          sources: [],
          body: "预算正文第一段",
          bodyTruncated: false,
          degraded: [],
        });
      }
      return json({ items: [], truncated: false, degraded: [] });
    });

    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("tab", { name: "知识库" }));
    await screen.findByText("召回预算");

    fireEvent.click(screen.getByRole("button", { name: "查看页面 召回预算" }));
    await screen.findByRole("region", { name: "页面内容" });
    fireEvent.click(screen.getByRole("button", { name: "查看页面 召回预算" }));
    expect(screen.queryByRole("region", { name: "页面内容" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "查看页面 召回预算" }).getAttribute("aria-pressed"),
    ).toBe("false");

    fireEvent.click(screen.getByRole("button", { name: "查看文档 Java 平台与运行机制" }));
    await screen.findByRole("region", { name: "文档内容" });
    fireEvent.click(screen.getByRole("button", { name: "查看文档 Java 平台与运行机制" }));
    expect(screen.queryByRole("region", { name: "文档内容" })).toBeNull();
    expect(
      screen
        .getByRole("button", { name: "查看文档 Java 平台与运行机制" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
  });

  it("refreshes the status snapshot silently after a successful pack action", async () => {
    const calls: Array<{
      url: string;
      method: string;
      resolve: (body: unknown, status?: number) => void;
    }> = [];
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      return new Promise<Response>((resolve) => {
        calls.push({
          url,
          method: init?.method ?? "GET",
          resolve: (body, status = 200) =>
            resolve(
              new Response(JSON.stringify(body), {
                status,
                headers: { "content-type": "application/json" },
              }),
            ),
        });
      });
    });
    const api = createUiApi("", fetcher);
    const aliveRef = { current: true };
    const onStorageChanged = vi.fn();
    let ops: ReturnType<typeof useOps> | null = null;
    function Harness() {
      ops = useOps({ api, aliveRef, tab: "status", storageReady: true, onStorageChanged });
      return null;
    }
    const view = render(<Harness />);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]!.url).toContain("/packs");
    await act(async () => {
      calls[0]!.resolve({ packs: [], audit: [], degraded: [] });
      await Promise.resolve();
    });
    await waitFor(() => expect(ops?.packsLoading).toBe(false));
    expect(onStorageChanged).not.toHaveBeenCalled();

    let write!: Promise<void>;
    act(() => {
      write = ops!.managePack({ action: "reimport", packId: "pack.one" });
    });
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]!.method).toBe("POST");
    await act(async () => {
      calls[1]!.resolve({ packs: [], audit: [], degraded: [] });
      await write;
    });
    expect(onStorageChanged).toHaveBeenCalledTimes(1);
    view.unmount();
  });
});
