// @vitest-environment jsdom
/**
 * 工作台加固回归：CSS 作用域根节点、刷新间隔校验/0 禁用、检索上限热收缩与超长输入重试边界。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import type { StatusDto } from "../../src/shared/dto";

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

function statusFetcher(onSearch?: (url: string) => void) {
  return vi.fn((url: string) => {
    if (url.includes("/status")) return json(statusDto);
    if (url.includes("/search")) {
      onSearch?.(url);
      return json({ items: [], truncated: false, degradedReasons: [] });
    }
    return json({ items: [], truncated: false, degraded: [] });
  });
}

describe("Workbench hardening", () => {
  it("wraps the styled root with data-anic-wiki so scoped root CSS matches", async () => {
    const fetcher = statusFetcher();
    const { container, rerender } = render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    const scope = container.querySelector('[data-anic-wiki="1"]') as HTMLElement;
    expect(scope.hasAttribute("style")).toBe(false);
    expect(scope.getAttribute("data-anic-wiki-surface")).toBe("conversation");
    expect(scope.hasAttribute("data-conversation-composer-overlay")).toBe(true);
    const root = scope.querySelector("section")!;
    expect(root.className).toMatch(/_root_/);
    expect(root.className).not.toMatch(/_rootMain_/);

    rerender(<Workbench refreshIntervalMs={0} surface="main" fetcher={fetcher} />);
    const mainScope = container.querySelector('[data-anic-wiki-surface="main"]') as HTMLElement;
    expect(mainScope.hasAttribute("data-conversation-composer-overlay")).toBe(false);
    const mainRoot = mainScope.querySelector("section")!;
    expect(mainRoot.className).toMatch(/_root_/);
    expect(mainRoot.className).toMatch(/_rootMain_/);
  });

  it("sanitizes invalid refresh interval and keeps auto refresh off when set to 0", async () => {
    const originalVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
    const statusUrls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) {
        statusUrls.push(url);
        return json(statusDto);
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    const setSpy = vi
      .spyOn(globalThis, "setInterval")
      .mockImplementation((() => 1) as unknown as typeof setInterval);
    try {
      const first = render(<Workbench refreshIntervalMs={-100} fetcher={fetcher} />);
      expect(setSpy.mock.calls.map((call) => call[1])).toEqual([5000]);
      await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
      first.unmount();

      setSpy.mockClear();
      statusUrls.length = 0;
      Object.defineProperty(document, "visibilityState", {
        value: "visible",
        configurable: true,
      });
      const second = render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
      expect(setSpy).not.toHaveBeenCalled();
      await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
      setSpy.mockClear();
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
      expect(statusUrls).toHaveLength(1);
      expect(setSpy).not.toHaveBeenCalled();
      second.unmount();
    } finally {
      setSpy.mockRestore();
      if (originalVisibility)
        Object.defineProperty(document, "visibilityState", originalVisibility);
      else Reflect.deleteProperty(document, "visibilityState");
    }
  });

  it("clamps and reruns an existing search when maxSearchResults shrinks", async () => {
    const searchUrls: string[] = [];
    const fetcher = statusFetcher((url) => searchUrls.push(url));
    const view = render(
      <Workbench refreshIntervalMs={0} maxSearchResults={10} fetcher={fetcher} />,
    );
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    const select = screen.getByLabelText("结果上限") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "10" } });
    fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await screen.findByText("没有匹配的证据片段。");
    expect(searchUrls[0]).toContain("limit=10");

    view.rerender(<Workbench refreshIntervalMs={0} maxSearchResults={3} fetcher={fetcher} />);
    await waitFor(() => expect(searchUrls).toHaveLength(2));
    expect(searchUrls[1]).toContain("limit=3");
    expect(searchUrls[1]).toContain("q=Alpha");
    await waitFor(() =>
      expect((screen.getByLabelText("结果上限") as HTMLSelectElement).value).toBe("3"),
    );
    expect(
      Array.from((screen.getByLabelText("结果上限") as HTMLSelectElement).options, (o) => o.value),
    ).toEqual(["3"]);
  });

  it("clears lastQuery on overlong input so retry never reuses the stale query", async () => {
    const searchUrls: string[] = [];
    const fetcher = statusFetcher((url) => searchUrls.push(url));
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    const input = screen.getByLabelText("检索证据");
    fireEvent.change(input, { target: { value: "alpha" } });
    fireEvent.submit(input.closest("form")!);
    await screen.findByText("没有匹配的证据片段。");
    expect(searchUrls).toHaveLength(1);
    expect(searchUrls[0]).toContain("q=alpha");

    fireEvent.change(input, { target: { value: "x".repeat(501) } });
    fireEvent.submit(input.closest("form")!);
    expect(await screen.findByText(/检索词超过 500 字符/)).toBeTruthy();
    expect(screen.queryByText("没有匹配的证据片段。")).toBeNull();
    expect(searchUrls).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await Promise.resolve();
    expect(searchUrls).toHaveLength(1);
  });
});
