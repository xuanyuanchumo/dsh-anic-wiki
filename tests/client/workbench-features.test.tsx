// @vitest-environment jsdom
/**
 * 工作台增强业务测试：键盘页签、检索上限/高亮/复制、召回与提案筛选、刷新保留旧数据与重试（配置解析见 workbench-view-options.test.tsx）。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import type { ProposalDto, RecallTraceDto, StatusDto } from "../../src/shared/dto";

const statusDto: StatusDto = {
  version: "0.1.0",
  host: {
    version: "0.3.0-rc.4",
    caps: { available: 11, total: 12, missing: ["sessionRecords"] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 1, chunks: 2 },
  compilation: { vault: "fs", pages: 1, proposalsPending: 1 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 10, failed: 0 },
  lastRecall: null,
  degraded: [],
  ui: { enabled: true, reason: "" },
};

const recallDto: RecallTraceDto = {
  items: [
    {
      traceId: "tr-1",
      sessionHash: "abcdef1234567890",
      turn: 1,
      route: "evidence",
      reason: "预算 1200",
      latencyMs: 12,
      tokens: { evidence: 100, wiki: 0, total: 100 },
      droppedIds: ["w1", "w2"],
      droppedPlanes: "wiki",
      degraded: true,
      createdAt: "2026-12-19T08:00:00.000Z",
    },
    {
      traceId: "tr-2",
      sessionHash: "fedcba0987654321",
      turn: 2,
      route: "wiki",
      reason: "背景知识",
      latencyMs: 4,
      tokens: { evidence: 0, wiki: 50, total: 50 },
      droppedIds: [],
      degraded: false,
      createdAt: "2026-12-19T08:01:00.000Z",
    },
  ],
};

const proposalsDto: ProposalDto = {
  items: [
    {
      proposalId: "prop-1",
      kind: "chronicle",
      targetPageId: "chronicle/2026-12-19",
      origin: "capture",
      status: "pending",
      summary: "新增今日会话摘要",
      createdAt: "2026-12-19T08:00:00.000Z",
      sources: ["[kb:a#1]"],
    },
    {
      proposalId: "prop-2",
      kind: "page",
      targetPageId: "wiki/page",
      origin: "compile",
      status: "committed",
      summary: "更新页面",
      createdAt: "2026-12-19T08:01:00.000Z",
      sources: [],
    },
  ],
  truncated: true,
  degraded: ["proposal_parse"],
};

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

describe("Workbench features", () => {
  it("supports roving tabIndex and Arrow/Home/End keyboard navigation with ARIA wiring", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/recall")) return json({ items: [] });
      if (url.includes("/proposals")) return json({ items: [], truncated: false, degraded: [] });
      return json({ items: [], truncated: false, degradedReasons: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    const tabs = screen.getAllByRole("tab");
    const tablist = screen.getByRole("tablist");
    expect(tabs[0]!.getAttribute("aria-selected")).toBe("true");
    const panelId = tabs[0]!.getAttribute("aria-controls");
    expect(panelId).toMatch(/^awiki-.+-panel-status$/);
    const panel = document.getElementById(panelId!);
    expect(panel?.getAttribute("role")).toBe("tabpanel");
    expect(panel?.getAttribute("aria-labelledby")).toBe(tabs[0]!.id);
    expect(tabs[0]!.tabIndex).toBe(0);
    expect(tabs[1]!.tabIndex).toBe(-1);
    tabs[0]!.focus();
    fireEvent.keyDown(tablist, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "健康" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "健康" }));
    fireEvent.keyDown(tablist, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "知识库" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "知识库" }));
    fireEvent.keyDown(tablist, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "检索" }).getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "检索" }));
    fireEvent.keyDown(tablist, { key: "End" });
    expect(screen.getByRole("tab", { name: "设置" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tablist, { key: "Home" });
    expect(screen.getByRole("tab", { name: "状态" }).getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tablist, { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "设置" }).getAttribute("aria-selected")).toBe("true");
  });

  it("wires search limit, marks matched terms, copies citation and reloads on limit change", async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(window.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const searchUrls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/search")) {
        searchUrls.push(url);
        return json({
          items: [
            {
              docId: "doc-alpha-0001",
              chunkId: 1,
              headingPath: "检索 > Alpha",
              snippet: "Alpha beta 预算说明",
              score: 0.9,
              offsets: { start: 0, end: 20 },
            },
            {
              docId: "doc-beta-0002",
              chunkId: 2,
              headingPath: "检索 > Beta",
              snippet: "beta 的补充说明",
              score: 0.7,
              offsets: { start: 21, end: 40 },
            },
          ],
          truncated: true,
          degradedReasons: ["lexical_fallback"],
        });
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} maxSearchResults={10} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    const limit = screen.getByLabelText("结果上限") as HTMLSelectElement;
    expect(limit.value).toBe("5");
    fireEvent.change(limit, { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "Alpha beta" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    expect(await screen.findByText("返回 2 条结果")).toBeTruthy();
    expect(searchUrls[0]).toContain("limit=10");
    expect(searchUrls[0]).toContain("q=Alpha+beta");
    expect(screen.getByText("降级原因：lexical_fallback")).toBeTruthy();
    expect(screen.getByText("仅显示前 2 条结果。")).toBeTruthy();
    const first = screen.getByText("[kb:doc-alpha-0001#1]").closest("li")!;
    expect(Array.from(first.querySelectorAll("mark"), (m) => m.textContent)).toEqual([
      "Alpha",
      "beta",
    ]);
    fireEvent.click(screen.getByRole("button", { name: "复制引用 [kb:doc-alpha-0001#1]" }));
    expect(await screen.findByText("已复制")).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith("[kb:doc-alpha-0001#1]");
    fireEvent.change(limit, { target: { value: "3" } });
    await waitFor(() => expect(searchUrls.length).toBe(2));
    expect(searchUrls[1]).toContain("limit=3");
    expect(searchUrls[1]).toContain("q=Alpha+beta");
    Reflect.deleteProperty(window.navigator, "clipboard");
  });

  it("rejects empty and overlong search input locally without issuing a request", async () => {
    const searchUrls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/search")) {
        searchUrls.push(url);
        return json({ items: [], truncated: false, degradedReasons: [] });
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    expect(await screen.findByText("错误 AW_BAD_REQUEST")).toBeTruthy();
    expect(screen.getByText(/请输入检索词/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "x".repeat(501) } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    expect(await screen.findByText(/检索词超过 500 字符/)).toBeTruthy();
    expect(searchUrls).toHaveLength(0);
  });

  it("filters recalls by route, expands dropped IDs and reloads with selected limit", async () => {
    const recallUrls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/recall")) {
        recallUrls.push(url);
        return json(recallDto);
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    const { container } = render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    fireEvent.click(screen.getByRole("tab", { name: "召回" }));
    expect(await screen.findByText("tr-1")).toBeTruthy();
    expect(screen.getByText("显示 2 / 2 条召回记录")).toBeTruthy();
    expect(screen.getByText(/token 100（证据 100 \/ Wiki 0）· 12ms · 丢弃 2（wiki）/)).toBeTruthy();
    expect(screen.getByText("降级")).toBeTruthy();
    expect(container.textContent).toContain("w1、w2");
    fireEvent.change(screen.getByLabelText("按路由筛选"), { target: { value: "wiki" } });
    expect(screen.getByText("tr-2")).toBeTruthy();
    expect(screen.queryByText("tr-1")).toBeNull();
    expect(screen.getByText("显示 1 / 2 条召回记录")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("按路由筛选"), { target: { value: "none" } });
    expect(screen.getByText("没有符合筛选条件的召回记录。")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("召回记录条数"), { target: { value: "10" } });
    await waitFor(() => expect(recallUrls.some((u) => u.includes("limit=10"))).toBe(true));
  });

  it("filters proposals, renders sources/degraded/truncated and reloads with selected limit", async () => {
    const proposalUrls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/recall")) return json({ items: [] });
      if (url.includes("/proposals")) {
        proposalUrls.push(url);
        return json(proposalsDto);
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    fireEvent.click(screen.getByRole("tab", { name: "提案" }));
    expect(await screen.findByText("prop-1")).toBeTruthy();
    expect(screen.getByText("提案降级：proposal_parse")).toBeTruthy();
    expect(screen.getByText("仅显示前 2 条提案。")).toBeTruthy();
    expect(screen.getByText("[kb:a#1]")).toBeTruthy();
    expect(
      screen.getByText("编年史 → chronicle/2026-12-19 · 来源 capture · 2026-12-19T08:00:00.000Z"),
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText("按状态筛选"), { target: { value: "committed" } });
    expect(screen.getByText("prop-2")).toBeTruthy();
    expect(screen.queryByText("prop-1")).toBeNull();
    fireEvent.change(screen.getByLabelText("按类型筛选"), { target: { value: "repair" } });
    expect(screen.getByText("没有符合筛选条件的提案。")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("按状态筛选"), { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText("按类型筛选"), { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText("提案显示条数"), { target: { value: "50" } });
    await waitFor(() => expect(proposalUrls.some((u) => u.includes("limit=50"))).toBe(true));
  });

  it("keeps last good status on refresh failure and retries from the error box", async () => {
    let calls = 0;
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) {
        calls += 1;
        return calls === 1 ? json(statusDto) : json({ error: "unavailable" }, 503);
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    expect(await screen.findByText("错误 AW_STORE_UNAVAILABLE")).toBeTruthy();
    expect(screen.getByText("sqlite-fts5 · 1 文档 / 2 片段")).toBeTruthy();
    expect(screen.getByText("以下为上次成功获取的状态，可能已过期。")).toBeTruthy();
    expect(screen.getByRole("button", { name: "刷新" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(calls).toBe(3));
  });

  it("warns when evidence index or wiki vault is unavailable", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) {
        return json({
          ...statusDto,
          evidence: { backend: "unavailable", documents: 0, chunks: 0 },
          compilation: { vault: "unavailable", pages: 0, proposalsPending: 0 },
        });
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    expect(await screen.findByText("证据索引不可用")).toBeTruthy();
    expect(screen.getByText("Wiki Vault 不可用")).toBeTruthy();
  });

  it("aborts an in-flight search when the next submission fails validation", async () => {
    let pendingSignal: AbortSignal | undefined;
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/search")) {
        pendingSignal = init?.signal ?? undefined;
        return new Promise<Response>((_resolve, reject) => {
          const abort = () => {
            const err = new Error("aborted");
            err.name = "AbortError";
            reject(err);
          };
          if (init?.signal?.aborted) abort();
          else init?.signal?.addEventListener("abort", abort, { once: true });
        });
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    const input = screen.getByLabelText("检索证据");
    fireEvent.change(input, { target: { value: "知识" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await waitFor(() => expect(pendingSignal).toBeTruthy());
    expect(screen.getByRole("button", { name: "检索中…" })).toBeTruthy();
    fireEvent.change(input, { target: { value: "   " } });
    fireEvent.submit(input.closest("form")!);
    expect(await screen.findByText(/请输入检索词/)).toBeTruthy();
    expect(pendingSignal!.aborted).toBe(true);
    expect(screen.queryByRole("button", { name: "检索中…" })).toBeNull();
    expect(screen.getByRole("button", { name: "搜索" })).toBeTruthy();
  });
});
