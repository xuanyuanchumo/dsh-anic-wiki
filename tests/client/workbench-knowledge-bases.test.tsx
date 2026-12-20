// @vitest-environment jsdom
/**
 * 现代前端知识库视图测试（FR-29/FR-30）：知识库分型卡片、遗留宿主回退、kb 筛选联动、
 * 召回范围与提案归属展示、入口徽标。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import type {
  KnowledgeBaseSummaryDto,
  ProposalDto,
  RecallTraceDto,
  SearchResultDto,
  StatusDto,
} from "../../src/shared/dto";

afterEach(() => cleanup());

const kbSummaries: KnowledgeBaseSummaryDto[] = [
  {
    id: "general",
    kind: "general",
    label: "通用知识库",
    description: "跨项目可复用的稳定事实、概念、对比与参考资料。",
    builtin: true,
    captureMode: "proposal",
    documents: 2,
    pages: 3,
  },
  {
    id: "experience",
    kind: "experience",
    label: "经验知识库",
    description: "方法、踩坑、决策依据与可复用的实践沉淀。",
    builtin: true,
    captureMode: "proposal",
    documents: 4,
    pages: 1,
  },
  {
    id: "project",
    kind: "project",
    label: "项目知识库",
    description: "与具体项目相关的架构、进度、约束与交付记录。",
    builtin: true,
    captureMode: "proposal",
    documents: 0,
    pages: 0,
  },
  {
    id: "ops",
    kind: "custom",
    label: "运维库",
    description: "值班与发布流程。",
    builtin: false,
    captureMode: "off",
    documents: 1,
    pages: 2,
  },
];

const statusDto: StatusDto = {
  version: "0.1.0",
  host: {
    version: "0.3.0-rc.4",
    caps: { available: 11, total: 12, missing: ["sessionRecords"] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 7, chunks: 12 },
  compilation: { vault: "fs", pages: 6, proposalsPending: 1 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 10, failed: 0 },
  lastRecall: null,
  degraded: [],
  ui: { enabled: true, reason: "" },
  knowledgeBases: kbSummaries,
};

const searchItem: SearchResultDto["items"][number] = {
  docId: "d1",
  chunkId: 0,
  score: 0.9,
  headingPath: "# 发布",
  snippet: "共享词 发布流程",
  offsets: { start: 0, end: 10 },
};

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

describe("workbench knowledge-base UI", () => {
  it("renders built-in and custom knowledge-base cards and falls back when host omits summaries", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      return json({ items: [], truncated: false, degraded: [] });
    });
    const { container, rerender } = render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    expect(screen.getByText("共 4 个知识库 · 支持配置扩展")).toBeTruthy();
    const cards = Array.from(container.querySelectorAll("[data-kb-id]")) as HTMLElement[];
    expect(cards.map((c) => c.getAttribute("data-kb-id"))).toEqual([
      "general",
      "experience",
      "project",
      "ops",
    ]);
    expect(cards[0]!.textContent).toContain("通用知识库");
    expect(cards[0]!.textContent).toContain("2 文档");
    expect(cards[0]!.textContent).toContain("3 页面");
    expect(cards[0]!.textContent).toContain("提案式捕获");
    expect(cards[3]!.textContent).toContain("自定义知识库 · ops · 扩展");
    expect(cards[3]!.textContent).toContain("仅手动");
    expect(cards[3]!.textContent).toContain("1 文档");
    expect(cards[3]!.textContent).toContain("2 页面");
    expect(screen.getAllByRole("button", { name: /^在.+中检索$/ })).toHaveLength(4);
    // 入口徽标与 SVG 图标，不使用文本符号
    expect(screen.getByText("会话页签")).toBeTruthy();
    expect(container.querySelectorAll("svg[aria-hidden='true']").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "返回会话" })).toBeNull();
    expect(container.querySelector("[data-default-write]")).toBeNull();

    // 旧 Host 不返回 knowledgeBases 时回退内置三类，计数为 0
    const legacyStatus: StatusDto = { ...statusDto };
    delete legacyStatus.knowledgeBases;
    delete legacyStatus.knowledgeBaseConfig;
    rerender(
      <Workbench
        refreshIntervalMs={0}
        surface="main"
        onBack={() => undefined}
        fetcher={vi.fn((url: string) =>
          url.includes("/status")
            ? json(legacyStatus)
            : json({ items: [], truncated: false, degraded: [] }),
        )}
      />,
    );
    expect(await screen.findByText("共 3 个知识库 · 支持配置扩展")).toBeTruthy();
    expect(screen.getByText("全局面板")).toBeTruthy();
    expect(screen.getByRole("button", { name: "返回会话" })).toBeTruthy();
    const fallbackCards = Array.from(document.querySelectorAll("[data-kb-id]")) as HTMLElement[];
    expect(fallbackCards.map((c) => c.getAttribute("data-kb-id"))).toEqual([
      "general",
      "experience",
      "project",
    ]);
    expect(fallbackCards[0]!.textContent).toContain("0 文档");
    expect(fallbackCards[0]!.textContent).toContain("0 页面");
  });

  it("passes kb filter to /search and reflects the range label and trace/proposal ownership", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      urls.push(url);
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/search")) {
        const body: SearchResultDto = {
          items: [searchItem],
          truncated: false,
          degradedReasons: [],
        };
        return json(body);
      }
      if (url.includes("/recall")) {
        const body: RecallTraceDto = {
          items: [
            {
              traceId: "tr-kb",
              sessionHash: "abcdef1234567890",
              turn: 1,
              route: "evidence",
              reason: "限定范围",
              latencyMs: 8,
              tokens: { evidence: 40, wiki: 0, total: 40 },
              droppedIds: [],
              degraded: false,
              createdAt: "2026-12-20T08:00:00.000Z",
              kbScope: ["experience", "ops"],
            },
          ],
        };
        return json(body);
      }
      if (url.includes("/proposals")) {
        const body: ProposalDto = {
          items: [
            {
              proposalId: "prop-kb",
              kind: "page",
              targetPageId: "exp-page",
              origin: "compile",
              status: "pending",
              summary: "经验页面",
              createdAt: "2026-12-20T08:01:00.000Z",
              sources: [],
              kbId: "ops",
            },
          ],
          truncated: false,
          degraded: [],
        };
        return json(body);
      }
      return json({});
    });

    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");

    // 从知识库卡片直达检索页并带入范围
    fireEvent.click(screen.getByRole("button", { name: "在经验知识库中检索" }));
    expect(screen.getByRole("tab", { name: "检索" }).getAttribute("aria-selected")).toBe("true");
    const select = screen.getByLabelText("知识库范围") as HTMLSelectElement;
    expect(Array.from(select.options).map((o) => o.textContent)).toEqual([
      "全部知识库",
      "通用知识库",
      "经验知识库",
      "项目知识库",
      "运维库",
    ]);
    expect(select.value).toBe("experience");
    fireEvent.change(select, { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "共享词" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await screen.findByText("返回 1 条结果");
    expect(screen.getByText("知识库范围：全部知识库")).toBeTruthy();
    expect(urls.some((u) => u.includes("/search") && !u.includes("kb="))).toBe(true);

    fireEvent.change(select, { target: { value: "experience" } });
    await waitFor(() =>
      expect(urls.some((u) => u.includes("/search") && u.includes("kb=experience"))).toBe(true),
    );
    expect(await screen.findByText("知识库范围：经验知识库")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "召回" }));
    expect(await screen.findByText("知识库范围：experience、ops")).toBeTruthy();
    const recallKb = screen.getByLabelText("按知识库筛选召回") as HTMLSelectElement;
    fireEvent.change(recallKb, { target: { value: "general" } });
    expect(screen.getByText("没有符合筛选条件的召回记录。")).toBeTruthy();
    fireEvent.change(recallKb, { target: { value: "experience" } });
    expect(screen.getByText("知识库范围：experience、ops")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "提案" }));
    expect(await screen.findByText("prop-kb")).toBeTruthy();
    expect(screen.getByText("ops")).toBeTruthy();
    const proposalKb = screen.getByLabelText("按知识库筛选提案") as HTMLSelectElement;
    fireEvent.change(proposalKb, { target: { value: "general" } });
    expect(screen.getByText("没有符合筛选条件的提案。")).toBeTruthy();
    fireEvent.change(proposalKb, { target: { value: "ops" } });
    expect(screen.getByText("prop-kb")).toBeTruthy();
  });

  it("shows default write and recall scope summaries with card badges", async () => {
    const configured: StatusDto = {
      ...statusDto,
      knowledgeBaseConfig: { defaultWrite: "ops", recallScope: ["experience", "ops"] },
    };
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(configured);
      return json({ items: [], truncated: false, degraded: [] });
    });
    const view = render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    const bar = document.querySelector("[data-default-write]") as HTMLElement;
    expect(bar).toBeTruthy();
    expect(bar.textContent).toContain("默认写入：运维库");
    expect(bar.textContent).toContain("逐轮召回：经验知识库、运维库");
    const card = (id: string): HTMLElement =>
      document.querySelector(`[data-kb-id="${id}"]`) as HTMLElement;
    expect(card("ops").textContent).toContain("默认写入");
    expect(card("ops").textContent).toContain("召回范围");
    expect(card("experience").textContent).toContain("召回范围");
    expect(card("experience").textContent).not.toContain("默认写入");
    expect(card("general").textContent).not.toContain("默认写入");
    expect(card("general").textContent).not.toContain("召回范围");

    view.unmount();
    const allScope: StatusDto = {
      ...statusDto,
      knowledgeBaseConfig: { defaultWrite: "general", recallScope: [] },
    };
    render(
      <Workbench
        refreshIntervalMs={0}
        fetcher={vi.fn((url: string) =>
          url.includes("/status")
            ? json(allScope)
            : json({ items: [], truncated: false, degraded: [] }),
        )}
      />,
    );
    await screen.findByText("知识库分型");
    expect(document.querySelector("[data-default-write]")?.textContent).toContain(
      "逐轮召回：全部知识库",
    );
    expect(card("general").textContent).toContain("默认写入");
    expect(card("general").textContent).toContain("召回范围");
    expect(card("project").textContent).toContain("召回范围");
  });

  it("clears stale results when switching knowledge-base scope fails", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/search")) {
        if (url.includes("kb=experience")) return json({ error: "boom" }, 500);
        const body: SearchResultDto = {
          items: [searchItem],
          truncated: false,
          degradedReasons: [],
        };
        return json(body);
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "共享词" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await screen.findByText("返回 1 条结果");
    expect(screen.getByText("知识库范围：全部知识库")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("知识库范围"), { target: { value: "experience" } });
    await screen.findByText(/请求失败（HTTP 500）/);
    expect(screen.queryByText("返回 1 条结果")).toBeNull();
    expect(screen.queryByText("共享词 发布流程")).toBeNull();

    fireEvent.change(screen.getByLabelText("知识库范围"), { target: { value: "all" } });
    await screen.findByText("返回 1 条结果");
    expect(screen.getByText("知识库范围：全部知识库")).toBeTruthy();
  });

  it("shows active knowledge-base scope when a filtered search returns no matches", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      urls.push(url);
      if (url.includes("/status")) return json(statusDto);
      return json({ items: [], truncated: false, degradedReasons: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("button", { name: "在经验知识库中检索" }));
    fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "无命中词" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    expect(await screen.findByText("没有匹配的证据片段。")).toBeTruthy();
    expect(screen.getByText("当前知识库范围：经验知识库。")).toBeTruthy();
    expect(urls.some((u) => u.includes("/search") && u.includes("kb=experience"))).toBe(true);
  });
});
