// @vitest-environment jsdom
/**
 * 工作台可访问性与交互回归：多实例 DOM id 唯一、ARIA 闭环、500 码点校验无原生截断、
 * 复制反馈跨结果重置并经 aria-live 区域播报。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import type { SearchResultDto, StatusDto } from "../../src/shared/dto";

const statusDto: StatusDto = {
  version: "0.1.0",
  host: {
    version: "0.3.0-rc.4",
    caps: { available: 11, total: 12, missing: ["sessionRecords"] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 1, chunks: 2 },
  compilation: { vault: "fs", pages: 1, proposalsPending: 0 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 10, failed: 0 },
  lastRecall: null,
  degraded: [],
  ui: { enabled: true, reason: "" },
};

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

const emptyResult: SearchResultDto = { items: [], truncated: false, degradedReasons: [] };

describe("Workbench accessibility and input boundaries", () => {
  it("generates unique tab/panel ids and valid aria wiring for multiple mounted instances", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      return json({ items: [], truncated: false, degraded: [] });
    });
    const { container } = render(
      <>
        <Workbench refreshIntervalMs={0} fetcher={fetcher} />
        <Workbench refreshIntervalMs={0} surface="main" fetcher={fetcher} />
      </>,
    );
    await screen.findAllByText("sqlite-fts5 · 1 文档 / 2 片段");
    const scopes = Array.from(container.querySelectorAll("[data-anic-wiki-surface]"));
    expect(scopes).toHaveLength(2);
    const panelIds: string[] = [];
    const tabIds: string[] = [];
    for (const scope of scopes) {
      const tabs = Array.from(scope.querySelectorAll('[role="tab"]'));
      expect(tabs).toHaveLength(8);
      for (const tab of tabs) tabIds.push(tab.id);
      const active = scope.querySelector('[role="tab"][aria-selected="true"]')!;
      const panel = scope.querySelector('[role="tabpanel"]')!;
      expect(active.getAttribute("aria-controls")).toBe(panel.id);
      expect(panel.getAttribute("aria-labelledby")).toBe(active.id);
      panelIds.push(panel.id);
    }
    expect(new Set(tabIds).size).toBe(tabIds.length);
    expect(new Set(panelIds).size).toBe(panelIds.length);
    expect(tabIds.every((id) => !id.startsWith("awiki-tab-"))).toBe(true);
    expect(panelIds.every((id) => !id.startsWith("awiki-panel-"))).toBe(true);
  });

  it("moves focus into the panel on click/programmatic switch but keeps it on the tab strip for keyboard", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      return json({ items: [], truncated: false, degraded: [] });
    });
    const { container } = render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findAllByText("sqlite-fts5 · 1 文档 / 2 片段");
    const scope = container.querySelector("[data-anic-wiki-surface]")!;

    // 鼠标点击：焦点移入新面板，键盘/读屏用户不会停留在已切换走的页签上。
    const healthTab = scope.querySelector<HTMLElement>('[role="tab"][id$="-tab-health"]')!;
    await act(async () => {
      fireEvent.click(healthTab);
    });
    await waitFor(() => {
      const panel = scope.querySelector<HTMLElement>('[role="tabpanel"]')!;
      expect(panel.id).toContain("-panel-health");
      expect(document.activeElement).toBe(panel);
    });
    // 每个 tabpanel 都必须可聚焦（tabIndex=-1），否则 focus() 不生效。
    expect(scope.querySelector('[role="tabpanel"]')!.getAttribute("tabindex")).toBe("-1");

    // 程序化/点击切换同时应经礼貌实时区播报当前视图，且不与其它 role=status 冲突。
    const announcer = scope.querySelector<HTMLElement>("[data-tab-announcer]")!;
    expect(announcer.getAttribute("aria-live")).toBe("polite");
    await waitFor(() => expect(announcer.textContent).toContain("健康"));

    // 键盘方向键：焦点留在页签条内部（APG 可选模式）。
    const activeTab = scope.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
    activeTab.focus();
    await act(async () => {
      fireEvent.keyDown(activeTab, { key: "ArrowRight" });
    });
    await waitFor(() => {
      const next = scope.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
      expect(next.id).toContain("-tab-kb");
      expect(document.activeElement).toBe(next);
    });
  });

  it("resets the scroll container when switching tabs so new panels start at the top", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      return json({ items: [], truncated: false, degraded: [] });
    });
    const { container } = render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findAllByText("sqlite-fts5 · 1 文档 / 2 片段");
    const scope = container.querySelector<HTMLElement>("section[aria-label='Anic Wiki 工作台']")!;

    // 模拟用户滚到页面中部后切页签。
    scope.scrollTop = 480;
    const searchTab = scope.querySelector<HTMLElement>('[role="tab"][id$="-tab-search"]')!;
    await act(async () => {
      fireEvent.click(searchTab);
    });
    await waitFor(() => {
      expect(scope.querySelector('[role="tabpanel"]')!.id).toContain("-panel-search");
      expect(scope.scrollTop).toBe(0);
    });
  });

  it("counts Unicode code points without native maxLength truncation and flags over-limit input", async () => {
    const searchUrls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/search")) {
        searchUrls.push(url);
        return json(emptyResult);
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} maxSearchResults={10} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    const input = screen.getByLabelText("检索证据") as HTMLInputElement;
    expect(input.hasAttribute("maxlength")).toBe(false);
    const hintId = input.getAttribute("aria-describedby")!;
    expect(document.getElementById(hintId)?.textContent).toContain("0/500 字符");

    const emoji500 = "😀".repeat(500);
    fireEvent.change(input, { target: { value: emoji500 } });
    expect(input.value).toBe(emoji500);
    expect(document.getElementById(hintId)?.textContent).toContain("500/500 字符");
    expect(input.getAttribute("aria-invalid")).toBeNull();
    fireEvent.submit(input.closest("form")!);
    await screen.findByText("没有匹配的证据片段。");
    expect(searchUrls).toHaveLength(1);

    const over = "😀".repeat(501);
    fireEvent.change(input, { target: { value: over } });
    expect(document.getElementById(hintId)?.textContent).toContain("501/500 字符（超出上限）");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    fireEvent.submit(input.closest("form")!);
    expect(await screen.findByText(/检索词超过 500 字符/)).toBeTruthy();
    expect(searchUrls).toHaveLength(1);
  });

  it("resets copy feedback on a new result and announces it through a live region", async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    Object.defineProperty(window.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const itemResult: SearchResultDto = {
      items: [
        {
          docId: "doc-alpha-0001",
          chunkId: 1,
          headingPath: "检索 > Alpha",
          snippet: "Alpha beta",
          score: 0.9,
          offsets: { start: 0, end: 10 },
        },
      ],
      truncated: false,
      degradedReasons: [],
    };
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/search")) return json(itemResult);
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    const input = screen.getByLabelText("检索证据");
    fireEvent.change(input, { target: { value: "Alpha" } });
    fireEvent.submit(input.closest("form")!);
    await screen.findByText("[kb:doc-alpha-0001#1]");
    fireEvent.click(screen.getByRole("button", { name: "复制引用 [kb:doc-alpha-0001#1]" }));
    expect(await screen.findByText("已复制")).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith("[kb:doc-alpha-0001#1]");
    expect(screen.getByRole("status").textContent).toContain("已复制");

    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe(""));
    expect(screen.getByRole("button", { name: "复制引用 [kb:doc-alpha-0001#1]" }).textContent).toBe(
      "复制引用",
    );
  });

  it("ignores a stale copy completion after a newer result arrives", async () => {
    let releaseCopy!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          releaseCopy = resolve;
        }),
    );
    Object.defineProperty(window.navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });
    const itemResult: SearchResultDto = {
      items: [
        {
          docId: "doc-alpha-0001",
          chunkId: 1,
          headingPath: "检索 > Alpha",
          snippet: "Alpha beta",
          score: 0.9,
          offsets: { start: 0, end: 10 },
        },
      ],
      truncated: false,
      degradedReasons: [],
    };
    let searchCount = 0;
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/search")) {
        searchCount++;
        return json(itemResult);
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    const input = screen.getByLabelText("检索证据");
    fireEvent.change(input, { target: { value: "Alpha" } });
    fireEvent.submit(input.closest("form")!);
    await screen.findByText("[kb:doc-alpha-0001#1]");
    fireEvent.click(screen.getByRole("button", { name: "复制引用 [kb:doc-alpha-0001#1]" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));

    // 旧复制仍在等待剪贴板时发起新检索，新结果到达后旧复制才迟到解决
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await waitFor(() => expect(searchCount).toBe(2));
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "搜索" }).textContent).toBe("搜索"),
    );
    await act(async () => {
      releaseCopy();
      await Promise.resolve();
    });
    expect(screen.queryByText("已复制")).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("");
    expect(screen.getByRole("button", { name: "复制引用 [kb:doc-alpha-0001#1]" }).textContent).toBe(
      "复制引用",
    );
    Reflect.deleteProperty(window.navigator, "clipboard");
  });
});
