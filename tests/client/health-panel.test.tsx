// @vitest-environment jsdom
/**
 * 健康巡检视图测试：懒加载、知识库范围筛选、只读清单、基线漂移、错误保留旧数据与页面定位跳转。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import type { HealthOverviewDto, StatusDto } from "../../src/shared/dto";
import { defaultKnowledgeBaseSummaries } from "../../src/shared/knowledge-bases";

const summaries = defaultKnowledgeBaseSummaries();

const statusDto: StatusDto = {
  version: "0.2.9",
  host: {
    version: "0.3.0-rc.4",
    caps: { available: 13, total: 14, missing: ["sessionRecords"] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 2, chunks: 4 },
  compilation: { vault: "fs", pages: 3, proposalsPending: 0 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 10, failed: 0 },
  lastRecall: null,
  degraded: [],
  ui: { enabled: true, reason: "" },
  knowledgeBases: summaries,
};

const healthAll: HealthOverviewDto = {
  kb: "all",
  generatedAt: "2026-12-21T00:00:00.000Z",
  summary: { conflicts: 1, missingApplicability: 1, stale: 1 },
  conflictCandidates: [
    {
      kbId: "general",
      pageIds: ["g1", "g2"],
      titles: ["Redis 缓存", "Redis 缓存（旧）"],
      kind: "version_variant",
      detail: "同主题但适用性声明不同，建议人工裁决",
    },
  ],
  missingApplicability: [
    {
      kbId: "experience",
      pageId: "exp-1",
      title: "Node 构建经验",
      type: "concept",
      detail: "建议补充 appliesTo",
    },
  ],
  staleCandidates: [
    {
      kbId: "project",
      pageId: "proj-1",
      title: "旧架构说明",
      reason: "valid_until_expired",
      detail: "validUntil 已过期，建议人工确认",
    },
  ],
  baselineDrift: {
    state: "changed",
    workspaceName: "dsh-anic-wiki",
    affectedPageIds: ["proj-1"],
    detail: "工作区基线已变化，1 个页面仍引用旧基线，建议重新运行基线编译",
  },
  degraded: [],
};

const healthExperience: HealthOverviewDto = {
  ...healthAll,
  kb: "experience",
  summary: { conflicts: 0, missingApplicability: 1, stale: 0 },
  conflictCandidates: [],
  staleCandidates: [],
  baselineDrift: { ...healthAll.baselineDrift!, affectedPageIds: [] },
};

const pageDetail = {
  kbId: "general",
  pageId: "g1",
  title: "Redis 缓存",
  type: "concept",
  summary: "缓存策略",
  tags: ["redis"],
  aliases: [],
  updated: "2026-12-20T00:00:00.000Z",
  sources: ["doc-1#c1"],
  body: "g1 页面正文内容",
  bodyTruncated: false,
  degraded: [],
};

const kbDetail = {
  kb: { ...summaries[0]!, documents: 1, pages: 1 },
  isDefaultWrite: true,
  inRecallScope: true,
  recallScopeAll: true,
  pages: [
    {
      pageId: "g1",
      title: "Redis 缓存",
      type: "concept",
      summary: "缓存策略",
      updated: "2026-12-20T00:00:00.000Z",
      sources: 1,
    },
  ],
  documents: [],
  truncated: false,
  degraded: [],
};

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

describe("HealthPanel via Workbench", () => {
  it("lazy-loads health tab, renders read-only candidates and baseline without write controls", async () => {
    const healthUrls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/health")) {
        healthUrls.push(url);
        return json(healthAll);
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 2 文档 / 4 片段");
    expect(healthUrls).toHaveLength(0);
    fireEvent.click(screen.getByRole("tab", { name: "健康" }));
    await screen.findByText("冲突候选（1）");
    expect(healthUrls).toEqual(["/api/anic-wiki/health"]);
    const panel = screen.getByRole("tabpanel");
    expect(panel.id).toMatch(/-panel-health$/);
    expect(panel.getAttribute("aria-busy")).toBe("false");
    expect(screen.getByText("Redis 缓存（旧）", { exact: false })).toBeTruthy();
    expect(screen.getByText("Node 构建经验")).toBeTruthy();
    expect(screen.getByText("旧架构说明")).toBeTruthy();
    expect(screen.getByText("版本变体")).toBeTruthy();
    expect(screen.getByText("有效期已过")).toBeTruthy();
    expect(screen.getByText("工作区：dsh-anic-wiki")).toBeTruthy();
    expect(screen.getByText("仍引用旧基线的页面")).toBeTruthy();
    expect(
      screen.getByText(
        "健康巡检仅只读报告，不自动修改页面；冲突裁决与内容更新仍需经编译提案与宿主人工审批。",
      ),
    ).toBeTruthy();
    const buttons = screen.getAllByRole("button").map((b) => b.textContent ?? "");
    for (const forbidden of ["审批", "提交", "删除", "合并", "写入", "忽略"]) {
      expect(buttons.some((label) => label.includes(forbidden))).toBe(false);
    }
  });

  it("reloads with the selected knowledge base scope and falls back when scope is removed", async () => {
    const healthUrls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/health")) {
        healthUrls.push(url);
        return json(url.includes("kb=experience") ? healthExperience : healthAll);
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 2 文档 / 4 片段");
    fireEvent.click(screen.getByRole("tab", { name: "健康" }));
    await screen.findByText("冲突候选（1）");
    fireEvent.change(screen.getByLabelText("按知识库筛选健康巡检"), {
      target: { value: "experience" },
    });
    await screen.findByText("范围 experience", { exact: false });
    expect(healthUrls).toContain("/api/anic-wiki/health?kb=experience");
    expect(screen.getByText("冲突候选（0）")).toBeTruthy();
    expect(screen.queryByText("Node 构建经验")).toBeTruthy();
    expect(screen.queryByText("旧架构说明")).toBeNull();
  });

  it("opens a readonly page viewer in the owning knowledge base from a health candidate", async () => {
    const pageUrls: string[] = [];
    const kbUrls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/health")) return json(healthAll);
      if (url.includes("/kb/page")) {
        pageUrls.push(url);
        return json(pageDetail);
      }
      if (url.includes("/kb?")) {
        kbUrls.push(url);
        return json(kbDetail);
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 2 文档 / 4 片段");
    fireEvent.click(screen.getByRole("tab", { name: "健康" }));
    await screen.findByText("冲突候选（1）");
    fireEvent.click(screen.getByRole("button", { name: "查看页面 Redis 缓存" }));
    expect(await screen.findByText("g1 页面正文内容")).toBeTruthy();
    expect(screen.getByRole("tab", { name: "知识库" }).getAttribute("aria-selected")).toBe("true");
    expect(kbUrls.some((url) => url.includes("kb=general"))).toBe(true);
    expect(pageUrls.some((url) => url.includes("kb=general") && url.includes("pageId=g1"))).toBe(
      true,
    );
  });

  it("renders the read-only knowledge quality section and lets users open a low-quality page", async () => {
    const healthWithQuality: HealthOverviewDto = {
      ...healthAll,
      quality: {
        pages: 3,
        averageScore: 82,
        grade: "B",
        gradeCounts: { A: 1, B: 1, C: 1, D: 0 },
        lowQualityCount: 1,
        dimensionAverages: {
          completeness: 30,
          traceability: 20,
          freshness: 18,
          connectivity: 14,
        },
        lowQuality: [
          {
            kbId: "general",
            pageId: "g2",
            title: "稀疏技能页",
            type: "skill",
            score: 52,
            grade: "D",
            weak: ["traceability", "connectivity"],
          },
        ],
      },
    };
    const pageUrls: string[] = [];
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/health")) return json(healthWithQuality);
      if (url.includes("/kb/page")) {
        pageUrls.push(url);
        return json({ ...pageDetail, pageId: "g2", title: "稀疏技能页", type: "skill" });
      }
      if (url.includes("/kb?")) return json(kbDetail);
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 2 文档 / 4 片段");
    fireEvent.click(screen.getByRole("tab", { name: "健康" }));
    await screen.findByText("综合质量均分 82 / 100");
    expect(screen.getByText("低质量 1")).toBeTruthy();
    expect(screen.getByText("稀疏技能页")).toBeTruthy();
    expect(screen.getByText("技能")).toBeTruthy();
    expect(screen.getByText("薄弱维度：可追溯性、连通性")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "查看页面 稀疏技能页" }));
    await waitFor(() =>
      expect(pageUrls.some((url) => url.includes("kb=general") && url.includes("pageId=g2"))).toBe(
        true,
      ),
    );
  });

  it("degrades gracefully when an older host omits the optional quality field", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/health")) return json(healthAll);
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 2 文档 / 4 片段");
    fireEvent.click(screen.getByRole("tab", { name: "健康" }));
    await screen.findByText("冲突候选（1）");
    expect(screen.getByText("当前宿主未提供知识质量评分。")).toBeTruthy();
  });

  it("shows structured error on failure, retries, and keeps stale data on refresh failure", async () => {
    let failHealth = true;
    let calls = 0;
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return json(statusDto);
      if (url.includes("/health")) {
        calls += 1;
        if (failHealth) return json({ error: "health_unavailable" }, 503);
        return json(healthAll);
      }
      return json({ items: [], truncated: false, degraded: [] });
    });
    render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText("sqlite-fts5 · 2 文档 / 4 片段");
    fireEvent.click(screen.getByRole("tab", { name: "健康" }));
    expect(await screen.findByText("错误 AW_STORE_UNAVAILABLE")).toBeTruthy();
    expect(screen.getByText(/健康巡检服务暂不可用/)).toBeTruthy();
    failHealth = false;
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await screen.findByText("冲突候选（1）");
    expect(calls).toBe(2);

    failHealth = true;
    fireEvent.click(screen.getByRole("button", { name: "刷新" }));
    await waitFor(() => expect(screen.getByText(/健康巡检服务暂不可用/)).toBeTruthy());
    expect(screen.getByText("以下为上次成功获取的巡检结果，可能已过期。")).toBeTruthy();
    expect(screen.getByText("冲突候选（1）")).toBeTruthy();
  });
});
