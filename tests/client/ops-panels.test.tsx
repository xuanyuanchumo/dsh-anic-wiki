// @vitest-environment jsdom
/**
 * 运维扩展视图测试（FR-58/FR-59）：提案详情/待审筛选、召回详情、知识包管理卡片与编译预览页。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { fireEvent, render, screen } from "@testing-library/react";
import { ProposalsPanel } from "../../src/client/views/ProposalsPanel";
import { RecallPanel } from "../../src/client/views/RecallPanel";
import { PackManager } from "../../src/client/views/PackManager";
import { CompilePanel } from "../../src/client/views/CompilePanel";
import { StatusPanel } from "../../src/client/views/StatusPanel";
import type { StatusDto } from "../../src/shared/dto";
import type { ProposalDto, RecallTraceDto } from "../../src/shared/dto";
import type {
  CompileOverviewDto,
  CompilePreviewDto,
  PacksDto,
  ProposalDetailDto,
} from "../../src/shared/ops-dto";

const proposals: ProposalDto = {
  items: [
    {
      proposalId: "p-abcdef12",
      kind: "page",
      targetPageId: "deploy-guide",
      origin: "compile",
      status: "pending",
      summary: "部署指南摘要",
      createdAt: "2026-12-20T00:00:00.000Z",
      sources: ["[kb:a#1]"],
      kbId: "general",
    },
    {
      proposalId: "p-committed9",
      kind: "chronicle",
      targetPageId: "daily-2026-12-20",
      origin: "capture",
      status: "committed",
      summary: "编年史摘要",
      createdAt: "2026-12-19T00:00:00.000Z",
      sources: [],
    },
  ],
  truncated: false,
  degraded: [],
};

const detail: ProposalDetailDto = {
  proposalId: "p-abcdef12",
  kind: "page",
  status: "pending",
  origin: "compile",
  targetPageId: "deploy-guide",
  kbId: "general",
  summary: "部署指南摘要",
  createdAt: "2026-12-20T00:00:00.000Z",
  expiresAt: "2026-12-25T00:00:00.000Z",
  expired: false,
  daysRemaining: 3,
  baseSha256: "a".repeat(64),
  sources: ["[kb:a#1]"],
  targetPageExists: true,
  patch: {
    operation: "create",
    title: "部署指南",
    type: "concept",
    summary: "patch 摘要",
    bodyPreview: "## 关键事实\n\n正文内容",
    bodyTruncated: true,
    tags: ["ops"],
    aliases: ["deploy"],
    sources: ["[kb:a#1]"],
  },
  degraded: [],
};

const recall: RecallTraceDto = {
  items: [
    {
      traceId: "tr-detail-1",
      sessionHash: "abcdef1234567890",
      turn: 2,
      route: "both",
      reason: "预算 900",
      latencyMs: 18,
      tokens: { evidence: 80, wiki: 40, total: 120 },
      droppedIds: ["w-dropped"],
      droppedPlanes: "wiki",
      degraded: false,
      createdAt: "2026-12-22T00:00:00.000Z",
      kbScope: ["general"],
      queryContext: { language: "zh-CN", version: "0.11.0", environment: "prod" },
      asOf: "2026-12-22T00:00:00.000Z",
      applicabilityNotes: [{ pageId: "p-old", reasons: ["version_mismatch"] }],
      ineligiblePageIds: ["p-superseded"],
    },
  ],
};

const packs: PacksDto = {
  packs: [
    {
      id: "anic-wiki.starter",
      version: "1.0.0",
      source: "release-asset",
      configuredEnabled: true,
      enabled: true,
      overridden: false,
      status: "ok",
      entries: 8,
      imported: 0,
      replaced: 0,
      unchanged: 8,
      failed: 0,
    },
    {
      id: "custom.off",
      source: "local-dir",
      configuredEnabled: true,
      enabled: false,
      overridden: true,
      status: "disabled",
      entries: 0,
      imported: 0,
      replaced: 0,
      unchanged: 0,
      failed: 0,
      reason: "disabled",
    },
  ],
  audit: [
    {
      ts: "2026-12-22T08:00:00.000Z",
      action: "disable",
      packId: "custom.off",
      ok: true,
      detail: "已停用并从索引移除 2 篇文档",
    },
  ],
  degraded: [],
};

describe("ProposalsPanel detail and pending view", () => {
  it("shows pending quick filter and opens read-only detail", () => {
    const onStatus = vi.fn();
    const onOpenDetail = vi.fn();
    render(
      <ProposalsPanel
        proposals={proposals}
        err={null}
        loading={false}
        limit={20}
        limitOptions={[20]}
        onLimitChange={() => undefined}
        statusFilter="all"
        onStatusFilterChange={onStatus}
        kindFilter="all"
        onKindFilterChange={() => undefined}
        onRetry={() => undefined}
        selectedId="p-abcdef12"
        detail={detail}
        onOpenDetail={onOpenDetail}
        onCloseDetail={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "仅看待审（1）" }));
    expect(onStatus).toHaveBeenCalledWith("pending");
    fireEvent.click(screen.getByRole("button", { name: "查看提案 p-abcdef12 详情" }));
    expect(onOpenDetail).toHaveBeenCalledWith("p-abcdef12");

    const card = screen.getByRole("region", { name: "提案详情" });
    expect(card.textContent).toContain("部署指南");
    expect(card.textContent).toContain("正文内容");
    expect(card.textContent).toContain("剩余 3 天");
    expect(card.textContent).toContain("目标页已存在");
    expect(card.textContent).toContain("正文已截断展示");
    expect(card.textContent).toContain("只读详情");
    expect(screen.queryByRole("button", { name: /审批|通过|拒绝|删除/ })).toBeNull();
  });
});

describe("RecallPanel detail expansion", () => {
  it("renders query context, as-of, applicability notes and ineligible ids", () => {
    render(
      <RecallPanel
        recall={recall}
        err={null}
        loading={false}
        limit={5}
        limitOptions={[5]}
        onLimitChange={() => undefined}
        routeFilter="all"
        onRouteFilterChange={() => undefined}
        onRetry={() => undefined}
      />,
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("查看检索详情");
    expect(text).toContain("语言 zh-CN");
    expect(text).toContain("版本 0.11.0");
    expect(text).toContain("as-of：2026-12-22T00:00:00.000Z");
    expect(text).toContain("p-superseded");
    expect(text).toContain("软降权 p-old：version_mismatch");
    expect(text).toContain("丢弃面 wiki");
  });
});

describe("StatusPanel configuredPacks compatibility", () => {
  const baseStatus = {
    version: "0.11.0",
    degraded: [],
    host: { version: "0.3.0", degraded: [], caps: { available: 14, total: 14, missing: [] } },
    tools: { registered: 11, failed: 0, names: [] },
    ui: { enabled: true },
    evidence: { backend: "sqlite-fts5", documents: 0 },
    observability: { enabled: false, retentionDays: 30 },
    lastRecall: null,
    compilation: { vault: "available", pages: 0, proposalsPending: 0 },
    storage: {
      mode: "local",
      snapshotPolicy: "portable",
      packs: [],
      configuredPacks: 1,
      remote: { enabled: false, urlConfigured: false, syncMode: "off", active: false },
    },
  } as unknown as StatusDto;
  const disabledPacks: PacksDto = {
    packs: [
      {
        id: "anic-wiki.starter",
        version: "1.0.0",
        source: "release-asset",
        configuredEnabled: true,
        enabled: false,
        overridden: true,
        status: "disabled",
        entries: 0,
        imported: 0,
        replaced: 0,
        unchanged: 0,
        failed: 0,
        reason: "disabled",
      },
    ],
    audit: [],
    degraded: [],
  };

  it("keeps PackManager visible when all configured packs are disabled", () => {
    render(
      <StatusPanel
        status={baseStatus}
        err={null}
        loading={false}
        onRetry={() => {}}
        packs={disabledPacks}
        onRetryPacks={() => {}}
        onPackAction={() => {}}
      />,
    );
    expect(screen.getByRole("region", { name: "知识包管理" })).toBeTruthy();
    expect(screen.getByText(/已配置外部知识包，当前均停用或待导入/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "启用知识包 anic-wiki.starter" })).toBeTruthy();
  });
});

describe("PackManager", () => {
  it("renders pack states, actions and audit tail", () => {
    const onAction = vi.fn();
    render(
      <PackManager
        packs={packs}
        err={null}
        loading={false}
        busyKey={null}
        onRetry={() => undefined}
        onAction={onAction}
      />,
    );
    const panel = screen.getByRole("region", { name: "知识包管理" });
    expect(panel.textContent).toContain("anic-wiki.starter @ 1.0.0");
    expect(panel.textContent).toContain("配置覆盖");
    expect(panel.textContent).toContain("停用并从索引移除 2 篇文档");
    fireEvent.click(screen.getByRole("button", { name: "重新导入知识包 anic-wiki.starter" }));
    expect(onAction).toHaveBeenCalledWith("reimport", "anic-wiki.starter");
    fireEvent.click(screen.getByRole("button", { name: "停用知识包 anic-wiki.starter" }));
    expect(onAction).toHaveBeenCalledWith("disable", "anic-wiki.starter");
    fireEvent.click(screen.getByRole("button", { name: "启用知识包 custom.off" }));
    expect(onAction).toHaveBeenCalledWith("enable", "custom.off");
  });

  it("disables actions while busy and renders errors", () => {
    render(
      <PackManager
        packs={packs}
        err={{ code: "AW_STORE_UNAVAILABLE", text: "知识包管理服务暂不可用", fix: "稍后重试" }}
        loading={false}
        busyKey="disable:anic-wiki.starter"
        onRetry={() => undefined}
        onAction={() => undefined}
      />,
    );
    expect(screen.getByRole("alert").textContent).toContain("知识包管理服务暂不可用");
    expect(
      (screen.getByRole("button", { name: "停用知识包 anic-wiki.starter" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "启用知识包 custom.off" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe("CompilePanel", () => {
  const overview: CompileOverviewDto = {
    kbId: "general",
    llmEnabled: false,
    documents: [
      { docId: "doc-1", title: "部署手册", kbId: "general", sourceType: "pack", chunkCount: 2 },
    ],
    truncated: false,
    recentProposals: [
      {
        proposalId: "p-recent1",
        targetPageId: "deploy-guide",
        status: "pending",
        summary: "最近编译提案",
        createdAt: "2026-12-21T00:00:00.000Z",
      },
    ],
    errorBookOpen: 1,
    degraded: [],
  };

  it("submits a read-only preview request with selected doc and optional fields", () => {
    const onPreview = vi.fn();
    render(
      <CompilePanel
        overview={overview}
        err={null}
        loading={false}
        kb=""
        kbOptions={[{ id: "general", label: "通用" }]}
        onKbChange={() => undefined}
        onRetry={() => undefined}
        preview={null}
        previewErr={null}
        previewLoading={false}
        onPreview={onPreview}
        onClearPreview={() => undefined}
      />,
    );
    expect(screen.getByText(/预览不会调用 LLM、不写错题本、不保存提案/)).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: /^来源文档/ }), {
      target: { value: "doc-1" },
    });
    fireEvent.change(screen.getByLabelText(/片段编号/), { target: { value: "1, 2" } });
    fireEvent.change(screen.getByLabelText(/页面标题/), { target: { value: "部署页面" } });
    fireEvent.change(screen.getByLabelText(/页面类型/), { target: { value: "concept" } });
    fireEvent.change(screen.getByLabelText(/^标签/), { target: { value: "ops, deploy" } });
    fireEvent.change(screen.getByLabelText(/^别名/), { target: { value: "deploy" } });
    fireEvent.change(screen.getByLabelText(/关联页面 ID/), { target: { value: "deploy-guide" } });
    fireEvent.change(screen.getByLabelText(/摘要或补充说明/), {
      target: { value: "补充摘要" },
    });
    fireEvent.click(screen.getByRole("button", { name: "运行只读预览" }));
    expect(onPreview).toHaveBeenCalledWith({
      docId: "doc-1",
      chunkIds: [1, 2],
      summary: "补充摘要",
      title: "部署页面",
      type: "concept",
      tags: ["ops", "deploy"],
      aliases: ["deploy"],
      relatedPageIds: ["deploy-guide"],
    });
  });

  it("validates chunk ids locally and renders preview drafts/errors", () => {
    const onPreview = vi.fn();
    const preview: CompilePreviewDto = {
      ok: false,
      draft: {
        pageId: "deploy-guide",
        title: "部署指南",
        type: "concept",
        summary: "摘要",
        bodyPreview: "正文预览",
        bodyTruncated: true,
        tags: ["ops"],
        aliases: [],
        relatedPageIds: ["related-page"],
        sources: ["doc-1#0"],
      },
      errors: [{ errorType: "missing_sources", pageId: "deploy-guide", detail: "缺少来源" }],
      degraded: ["preview_degraded"],
    };
    render(
      <CompilePanel
        overview={overview}
        err={null}
        loading={false}
        kb="general"
        kbOptions={[]}
        onKbChange={() => undefined}
        onRetry={() => undefined}
        preview={preview}
        previewErr={null}
        previewLoading={false}
        onPreview={onPreview}
        onClearPreview={() => undefined}
        onOpenProposal={() => undefined}
      />,
    );
    fireEvent.change(screen.getByRole("combobox", { name: /^来源文档/ }), {
      target: { value: "doc-1" },
    });
    fireEvent.change(screen.getByLabelText(/片段编号/), { target: { value: "abc" } });
    fireEvent.click(screen.getByRole("button", { name: "运行只读预览" }));
    expect(onPreview).not.toHaveBeenCalled();
    expect(
      screen.getAllByRole("alert").some((el) => el.textContent?.includes("片段编号必须是非负整数")),
    ).toBe(true);

    fireEvent.change(screen.getByLabelText(/片段编号/), { target: { value: "1,2" } });
    fireEvent.click(screen.getByRole("button", { name: "运行只读预览" }));
    expect(onPreview).toHaveBeenCalledWith({ docId: "doc-1", chunkIds: [1, 2] });

    const result = screen.getByRole("region", { name: "编译预览结果" });
    expect(result.textContent).toContain("草稿校验未通过");
    expect(result.textContent).toContain("missing_sources");
    expect(result.textContent).toContain("正文预览");
    expect(result.textContent).toContain("未写入任何页面、提案或错题本");
    expect(screen.getByRole("button", { name: "查看详情" })).toBeTruthy();
  });
});
