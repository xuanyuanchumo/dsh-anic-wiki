// @vitest-environment jsdom
/**
 * 工作台并发与生命周期回归：状态轮询合并、手动刷新替换、刷新间隔热更新不中断检索、
 * 在途检索随上限切换/收缩重跑，以及卸载中止在途请求。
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

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function deferredResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

interface PendingCall {
  url: string;
  signal: AbortSignal | undefined;
  resolve: (value: Response) => void;
}

function captureIntervals() {
  const callbacks: Array<() => void> = [];
  const periods: Array<number | undefined> = [];
  const realSetInterval = globalThis.setInterval.bind(globalThis);
  const spy = vi.spyOn(globalThis, "setInterval").mockImplementation(((
    fn: () => void,
    ms?: number,
    ...args: unknown[]
  ) => {
    // 只截获工作台轮询定时器（≥500ms）；Testing Library waitFor 的 50ms 定时器继续走真实实现
    if (ms !== undefined && ms >= 500) {
      callbacks.push(fn);
      periods.push(ms);
      return 900000 + callbacks.length;
    }
    return realSetInterval(fn, ms, ...args);
  }) as unknown as typeof setInterval);
  return { spy, callbacks, periods };
}

describe("Workbench concurrency and lifecycle", () => {
  it("coalesces background status refreshes while a request is in flight", async () => {
    const intervals = captureIntervals();
    const pending: PendingCall[] = [];
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/status")) {
        const next = deferredResponse();
        pending.push({ url, signal: init?.signal ?? undefined, resolve: next.resolve });
        return next.promise;
      }
      return Promise.resolve(response({ items: [], truncated: false, degraded: [] }));
    });
    try {
      const view = render(<Workbench refreshIntervalMs={500} fetcher={fetcher} />);
      await waitFor(() => expect(pending).toHaveLength(1));
      expect(intervals.periods).toEqual([500]);
      expect(screen.getByText("加载状态中…")).toBeTruthy();
      expect(screen.getByRole("tabpanel").getAttribute("aria-busy")).toBe("true");

      intervals.callbacks[0]!();
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
      expect(pending).toHaveLength(1);
      expect(pending[0]!.signal?.aborted).toBe(false);

      pending[0]!.resolve(response(statusDto));
      await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
      expect(screen.queryByText("加载状态中…")).toBeNull();
      await waitFor(() =>
        expect(screen.getByRole("tabpanel").getAttribute("aria-busy")).toBe("false"),
      );

      intervals.callbacks[0]!();
      await waitFor(() => expect(pending).toHaveLength(2));
      intervals.callbacks[0]!();
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
      expect(pending).toHaveLength(2);
      expect(pending[1]!.signal?.aborted).toBe(false);
      pending[1]!.resolve(response(statusDto));
      await waitFor(() =>
        expect(screen.getByRole("tabpanel").getAttribute("aria-busy")).toBe("false"),
      );
      view.unmount();
    } finally {
      intervals.spy.mockRestore();
    }
  });

  it("lets a manual refresh supersede a background request and clear loading cleanly", async () => {
    const intervals = captureIntervals();
    const pending: PendingCall[] = [];
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/status")) {
        const next = deferredResponse();
        pending.push({ url, signal: init?.signal ?? undefined, resolve: next.resolve });
        return next.promise;
      }
      return Promise.resolve(response({ items: [], truncated: false, degraded: [] }));
    });
    try {
      const view = render(<Workbench refreshIntervalMs={500} fetcher={fetcher} />);
      await waitFor(() => expect(pending).toHaveLength(1));
      pending[0]!.resolve(response(statusDto));
      await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");

      intervals.callbacks[0]!();
      await waitFor(() => expect(pending).toHaveLength(2));
      fireEvent.click(screen.getByRole("button", { name: "刷新" }));
      await waitFor(() => expect(pending).toHaveLength(3));
      expect(pending[1]!.signal?.aborted).toBe(true);
      expect(screen.getByRole("button", { name: "刷新中…" })).toBeTruthy();
      expect(screen.getByRole("tabpanel").getAttribute("aria-busy")).toBe("true");

      pending[1]!.resolve(response({ ...statusDto, version: "9.9.9" }));
      pending[2]!.resolve(response(statusDto));
      await waitFor(() => expect(screen.getByRole("button", { name: "刷新" })).toBeTruthy());
      expect(screen.queryByText("9.9.9")).toBeNull();
      expect(screen.getByText("0.1.0")).toBeTruthy();
      await waitFor(() =>
        expect(screen.getByRole("tabpanel").getAttribute("aria-busy")).toBe("false"),
      );
      view.unmount();
    } finally {
      intervals.spy.mockRestore();
    }
  });

  it("re-registers polling without aborting an in-flight search when refreshIntervalMs changes", async () => {
    const intervals = captureIntervals();
    const searches: PendingCall[] = [];
    let statusCalls = 0;
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/status")) {
        statusCalls += 1;
        return Promise.resolve(response(statusDto));
      }
      if (url.includes("/search")) {
        const next = deferredResponse();
        searches.push({ url, signal: init?.signal ?? undefined, resolve: next.resolve });
        return next.promise;
      }
      return Promise.resolve(response({ items: [], truncated: false, degraded: [] }));
    });
    try {
      const view = render(<Workbench refreshIntervalMs={500} fetcher={fetcher} />);
      await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
      fireEvent.click(screen.getByRole("tab", { name: "检索" }));
      fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "Alpha" } });
      fireEvent.click(screen.getByRole("button", { name: "搜索" }));
      await waitFor(() => expect(searches).toHaveLength(1));

      view.rerender(<Workbench refreshIntervalMs={1000} fetcher={fetcher} />);
      expect(searches[0]!.signal?.aborted).toBe(false);
      expect(statusCalls).toBe(1);
      expect(intervals.periods).toEqual([500, 1000]);
      expect(screen.getByRole("button", { name: "检索中…" })).toBeTruthy();

      searches[0]!.resolve(response({ items: [], truncated: false, degradedReasons: [] }));
      await screen.findByText("没有匹配的证据片段。");
      view.unmount();
    } finally {
      intervals.spy.mockRestore();
    }
  });

  it("reruns an in-flight search when the limit changes or maxSearchResults shrinks", async () => {
    const searches: PendingCall[] = [];
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/status")) return Promise.resolve(response(statusDto));
      if (url.includes("/search")) {
        const next = deferredResponse();
        searches.push({ url, signal: init?.signal ?? undefined, resolve: next.resolve });
        return next.promise;
      }
      return Promise.resolve(response({ items: [], truncated: false, degraded: [] }));
    });
    const view = render(
      <Workbench refreshIntervalMs={0} maxSearchResults={10} fetcher={fetcher} />,
    );
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await waitFor(() => expect(searches).toHaveLength(1));
    expect(searches[0]!.url).toContain("limit=5");

    const select = screen.getByLabelText("结果上限") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "3" } });
    await waitFor(() => expect(searches).toHaveLength(2));
    expect(searches[0]!.signal?.aborted).toBe(true);
    expect(searches[1]!.url).toContain("limit=3");

    searches[1]!.resolve(response({ items: [], truncated: false, degradedReasons: [] }));
    await screen.findByText("没有匹配的证据片段。");
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await waitFor(() => expect(searches).toHaveLength(3));
    expect(searches[2]!.url).toContain("limit=3");

    view.rerender(<Workbench refreshIntervalMs={0} maxSearchResults={1} fetcher={fetcher} />);
    await waitFor(() => expect(searches).toHaveLength(4));
    expect(searches[2]!.signal?.aborted).toBe(true);
    expect(searches[3]!.url).toContain("limit=1");
    await waitFor(() => expect(select.value).toBe("1"));
    searches[3]!.resolve(response({ items: [], truncated: false, degradedReasons: [] }));
    await screen.findByText("没有匹配的证据片段。");
  });

  it("retries a failed search when the result limit changes", async () => {
    const searchUrls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return Promise.resolve(response(statusDto));
      if (url.includes("/search")) {
        searchUrls.push(url);
        if (searchUrls.length === 1)
          return Promise.resolve(response({ error: "AW_INTERNAL" }, 500));
        return Promise.resolve(response({ items: [], truncated: false, degradedReasons: [] }));
      }
      return Promise.resolve(response({ items: [], truncated: false, degraded: [] }));
    });
    render(<Workbench refreshIntervalMs={0} maxSearchResults={10} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await waitFor(() => expect(searchUrls).toHaveLength(1));
    expect(searchUrls[0]).toContain("limit=5");
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());

    fireEvent.change(screen.getByLabelText("结果上限"), { target: { value: "3" } });
    await waitFor(() => expect(searchUrls).toHaveLength(2));
    expect(searchUrls[1]).toContain("limit=3");
    await screen.findByText("没有匹配的证据片段。");
  });

  it("aborts in-flight requests on unmount and ignores late settlements", async () => {
    const searches: PendingCall[] = [];
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (url.includes("/status")) return Promise.resolve(response(statusDto));
      if (url.includes("/search")) {
        const next = deferredResponse();
        searches.push({ url, signal: init?.signal ?? undefined, resolve: next.resolve });
        return next.promise;
      }
      return Promise.resolve(response({ items: [], truncated: false, degraded: [] }));
    });
    const view = render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 1 文档 / 2 片段");
    fireEvent.click(screen.getByRole("tab", { name: "检索" }));
    fireEvent.change(screen.getByLabelText("检索证据"), { target: { value: "Alpha" } });
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await waitFor(() => expect(searches).toHaveLength(1));
    view.unmount();
    expect(searches[0]!.signal?.aborted).toBe(true);
    searches[0]!.resolve(response({ items: [], truncated: false, degradedReasons: [] }));
    await Promise.resolve();
  });
});
