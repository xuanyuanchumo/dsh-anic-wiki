// @vitest-environment jsdom
/**
 * 知识库只读页面查看器测试：点击页面清单拉取 /kb/page、展示正文/元数据/来源、只读边界、
 * 关闭、失败保留旧详情与重试、切换知识库自动关闭。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import { defaultKnowledgeBaseSummaries } from "../../src/shared/knowledge-bases";
import type {
  KnowledgeBaseDetailDto,
  KnowledgeBasePageDetailDto,
  StatusDto,
} from "../../src/shared/dto";

afterEach(() => cleanup());

const statusDto: StatusDto = {
  version: "0.2.3",
  host: {
    version: "0.3.0-rc.4",
    caps: { available: 12, total: 12, missing: [] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 1, chunks: 4 },
  compilation: { vault: "fs", pages: 1, proposalsPending: 0 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 10, failed: 0 },
  lastRecall: null,
  degraded: [],
  ui: { enabled: true, reason: "" },
  knowledgeBases: defaultKnowledgeBaseSummaries(),
  knowledgeBaseConfig: { defaultWrite: "general", recallScope: [] },
};

function kbDetail(kbId: string): KnowledgeBaseDetailDto {
  const summary = defaultKnowledgeBaseSummaries().find((kb) => kb.id === kbId)!;
  const page =
    kbId === "general"
      ? {
          pageId: "budget-page",
          title: "召回预算",
          type: "concept" as const,
          summary: "预算说明",
          updated: "2026-12-19T10:00:00Z",
          sources: 2,
        }
      : {
          pageId: "exp-page",
          title: "经验条目",
          type: "entity" as const,
          summary: "经验摘要",
          updated: "2026-12-20T10:00:00Z",
          sources: 1,
        };
  return {
    kb: { ...summary, documents: 1, pages: 1 },
    isDefaultWrite: kbId === "general",
    inRecallScope: true,
    recallScopeAll: true,
    pages: [page],
    documents: [
      {
        docId: `doc-${kbId}`,
        sourceName: `${summary.label}手册.md`,
        chunkCount: 3,
        importedAt: "2026-12-19T08:00:00Z",
      },
    ],
    truncated: false,
    degraded: [],
  };
}

function pageDetail(kbId: string, pageId: string): KnowledgeBasePageDetailDto {
  if (kbId === "experience" || pageId === "exp-page") {
    return {
      kbId: "experience",
      pageId: "exp-page",
      title: "经验条目",
      type: "entity",
      summary: "经验摘要",
      tags: ["实践"],
      aliases: [],
      updated: "2026-12-20T10:00:00Z",
      sources: ["cccccccccccccccc#0@0123456789abcdef"],
      body: "经验正文",
      bodyTruncated: false,
      degraded: [],
    };
  }
  return {
    kbId: "general",
    pageId: "budget-page",
    title: "召回预算",
    type: "concept",
    summary: "预算说明",
    aliases: ["预算别名"],
    tags: ["预算", "召回"],
    updated: "2026-12-19T10:00:00Z",
    sources: ["aaaaaaaaaaaaaaaa#0@0123456789abcdef", "bbbbbbbbbbbbbbbb#1"],
    body: "## Key Facts\n\n- 预算正文第一段\n- 第二行",
    bodyTruncated: false,
    degraded: [],
    appliesTo: { language: "java", versionRange: ">=17 <21", environment: "node" },
    validFrom: "2026-01-01T00:00:00.000Z",
    validUntil: "2027-01-01T00:00:00.000Z",
  };
}

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

describe("knowledge base read-only page viewer", () => {
  it("opens a page read-only panel with body/tags/aliases/sources and closes it", async () => {
    const urls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      urls.push(url);
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/kb/page")) {
        const u = new URL(url, "http://localhost");
        return json(pageDetail(u.searchParams.get("kb")!, u.searchParams.get("pageId")!));
      }
      if (url.includes("/kb?")) {
        const u = new URL(url, "http://localhost");
        return json(kbDetail(u.searchParams.get("kb")!));
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("tab", { name: "知识库" }));
    await screen.findByText("召回预算");
    expect(screen.queryByRole("region", { name: "页面内容" })).toBeNull();

    const openButton = screen.getByRole("button", { name: "查看页面 召回预算" });
    fireEvent.click(openButton);
    const panel = await screen.findByRole("region", { name: "页面内容" });
    expect(await within(panel).findByText("预算正文第一段", { exact: false })).toBeTruthy();
    expect(within(panel).getByText("只读", { exact: false })).toBeTruthy();
    expect(within(panel).getByText("预算")).toBeTruthy();
    expect(within(panel).getByText("召回")).toBeTruthy();
    expect(within(panel).getByText("预算别名")).toBeTruthy();
    expect(within(panel).getByText("aaaaaaaaaaaaaaaa#0@0123456789abcdef")).toBeTruthy();
    expect(within(panel).getByText("bbbbbbbbbbbbbbbb#1")).toBeTruthy();
    expect(within(panel).getByText("预算说明")).toBeTruthy();
    expect(within(panel).getByText("适用范围")).toBeTruthy();
    expect(within(panel).getByText("语言 java")).toBeTruthy();
    expect(within(panel).getByText("版本 >=17 <21")).toBeTruthy();
    expect(within(panel).getByText("环境 node")).toBeTruthy();
    expect(within(panel).getByText("生命周期")).toBeTruthy();
    expect(within(panel).getByText("生效 2026-01-01T00:00:00.000Z")).toBeTruthy();
    expect(within(panel).getByText("失效 2027-01-01T00:00:00.000Z")).toBeTruthy();
    expect(panel.querySelector("article")).toBeTruthy();
    expect(panel.querySelector("textarea")).toBeNull();
    expect(panel.querySelector("input[type='text']")).toBeTruthy();
    expect(panel.querySelector("[contenteditable]")).toBeNull();
    const buttonLabels = within(panel)
      .getAllByRole("button")
      .map((b) => b.textContent?.trim() || "");
    expect(buttonLabels).toEqual(
      expect.arrayContaining(["关闭页面", "要点总结", "生成复习题", "提问"]),
    );
    expect(buttonLabels.some((label) => /删除|审批|写入/.test(label))).toBe(false);
    expect(panel.textContent).not.toContain("删除");
    expect(panel.textContent).not.toContain("审批");
    expect(openButton.getAttribute("aria-pressed")).toBe("true");
    expect(urls.some((u) => u.includes("/kb/page?kb=general&pageId=budget-page"))).toBe(true);

    fireEvent.click(within(panel).getByRole("button", { name: "关闭页面" }));
    expect(screen.queryByRole("region", { name: "页面内容" })).toBeNull();
    expect(openButton.getAttribute("aria-pressed")).toBe("false");
  });

  it("keeps previous page content on refresh error and retries without write actions", async () => {
    let failPage = false;
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/kb/page")) {
        if (failPage) return json({ error: "unavailable" }, 503);
        const u = new URL(url, "http://localhost");
        return json(pageDetail(u.searchParams.get("kb")!, u.searchParams.get("pageId")!));
      }
      if (url.includes("/kb?")) {
        const u = new URL(url, "http://localhost");
        return json(kbDetail(u.searchParams.get("kb")!));
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("tab", { name: "知识库" }));
    await screen.findByText("召回预算");
    fireEvent.click(screen.getByRole("button", { name: "查看页面 召回预算" }));
    const panel = await screen.findByRole("region", { name: "页面内容" });
    await within(panel).findByText("预算正文第一段", { exact: false });

    failPage = true;
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    expect(await within(panel).findByText("错误 AW_STORE_UNAVAILABLE")).toBeTruthy();
    expect(within(panel).getByText("预算正文第一段", { exact: false })).toBeTruthy();
    expect(within(panel).getByText(/上次成功获取的页面内容/)).toBeTruthy();
    const errorButtons = within(panel)
      .getAllByRole("button")
      .map((b) => b.textContent?.trim() || "");
    expect(errorButtons).toEqual(expect.arrayContaining(["关闭页面", "重试"]));
    expect(errorButtons.some((label) => /删除|审批|写入/.test(label))).toBe(false);

    failPage = false;
    fireEvent.click(within(panel).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(within(panel).queryByText("错误 AW_STORE_UNAVAILABLE")).toBeNull());
    expect(within(panel).getByText("预算正文第一段", { exact: false })).toBeTruthy();
  });

  it("shows truncation notice and closes the page panel when switching KB", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/kb/page")) {
        const u = new URL(url, "http://localhost");
        const kb = u.searchParams.get("kb")!;
        return json({
          ...pageDetail(kb, u.searchParams.get("pageId")!),
          ...(kb === "general" ? { bodyTruncated: true } : {}),
        });
      }
      if (url.includes("/kb?")) {
        const u = new URL(url, "http://localhost");
        return json(kbDetail(u.searchParams.get("kb")!));
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("知识库分型");
    fireEvent.click(screen.getByRole("tab", { name: "知识库" }));
    await screen.findByText("召回预算");
    fireEvent.click(screen.getByRole("button", { name: "查看页面 召回预算" }));
    const panel = await screen.findByRole("region", { name: "页面内容" });
    expect(await within(panel).findByText(/仅显示前 20000 字符/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: /经验知识库/ }));
    await screen.findByText("经验条目");
    await waitFor(() => expect(screen.queryByRole("region", { name: "页面内容" })).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "查看页面 经验条目" }));
    const expPanel = await screen.findByRole("region", { name: "页面内容" });
    expect(await within(expPanel).findByText("经验正文")).toBeTruthy();
    expect(within(expPanel).getByText("实践")).toBeTruthy();
  });
});
