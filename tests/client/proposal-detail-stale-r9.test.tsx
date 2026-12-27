// @vitest-environment jsdom
/**
 * 第九轮导航回归：提案详情面板在列表刷新后若目标提案已消失，必须关闭旧详情，
 * 不得继续展示陈旧提案正文（只读详情面板的会话/导航一致性）。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Workbench } from "../../src/client/workbench";
import type { ProposalDetailDto } from "../../src/shared/ops-dto";
import type { ProposalDto, StatusDto } from "../../src/shared/dto";

afterEach(() => cleanup());

const statusDto: StatusDto = {
  version: "0.12.0",
  host: {
    version: "0.3.0-rc.5",
    caps: { available: 13, total: 14, missing: ["sessionRecords"] },
    degraded: [],
  },
  evidence: { backend: "sqlite-fts5", documents: 1, chunks: 2 },
  compilation: { vault: "fs", pages: 1, proposalsPending: 1 },
  observability: { enabled: true, retentionDays: 30 },
  tools: { registered: 12, failed: 0 },
  lastRecall: null,
  degraded: [],
  ui: { enabled: true, reason: "" },
};

const PROPOSAL_ID = "p-r9stale0001";

function proposalDto(ids: string[]): ProposalDto {
  return {
    items: ids.map((id) => ({
      proposalId: id,
      kind: "page",
      targetPageId: "kb-page",
      origin: "compile",
      status: "pending",
      summary: `提案 ${id} 摘要`,
      createdAt: "2026-12-27T08:00:00.000Z",
      sources: [],
    })),
    truncated: false,
    degraded: [],
  };
}

function detailDto(id: string): ProposalDetailDto {
  return {
    proposalId: id,
    kind: "page",
    targetPageId: "kb-page",
    origin: "compile",
    status: "pending",
    summary: `提案 ${id} 摘要`,
    createdAt: "2026-12-27T08:00:00.000Z",
    expiresAt: "2026-12-30T08:00:00.000Z",
    expired: false,
    daysRemaining: 3,
    targetPageExists: false,
    baseSha256: null,
    patch: {
      operation: "create",
      title: "陈旧标题",
      type: "concept",
      summary: "补丁摘要",
      bodyPreview: "补丁正文预览",
      bodyTruncated: false,
      tags: [],
      aliases: [],
      sources: [],
    },
    sources: [],
    degraded: [],
  };
}

describe("proposal detail stale navigation (round 9)", () => {
  it("closes the detail panel when the refreshed proposal list no longer contains it", async () => {
    let proposalIds = [PROPOSAL_ID];
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/status")) return Promise.resolve(json(statusDto));
      if (url.includes("/proposals")) return Promise.resolve(json(proposalDto(proposalIds)));
      if (url.includes(`/proposal?`)) {
        const id = new URL(url, "http://localhost").searchParams.get("proposalId") ?? "";
        return Promise.resolve(json(detailDto(id)));
      }
      return Promise.resolve(json({ items: [], truncated: false, degraded: [] }));
    });
    const view = render(<Workbench refreshIntervalMs={0} fetcher={fetcher} />);
    await screen.findByText(/sqlite-fts5 · 1 文档/);

    // 切到提案页签并打开详情。
    const scope = view.container.querySelector("[data-anic-wiki-surface]")!;
    fireEvent.click(scope.querySelector<HTMLElement>('[role="tab"][id$="-tab-proposals"]')!);
    await screen.findByText(`提案 ${PROPOSAL_ID} 摘要`);
    fireEvent.click(screen.getByRole("button", { name: `查看提案 ${PROPOSAL_ID} 详情` }));
    const detail = await screen.findByRole("region", { name: "提案详情" });
    expect(detail.textContent).toContain("补丁正文预览");

    // 服务端刷新后该提案已不在待审列表（被审批/过期清理）：刷新列表。
    proposalIds = [];
    fireEvent.click(screen.getByRole("button", { name: "刷新提案" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: `查看提案 ${PROPOSAL_ID} 详情` })).toBeNull(),
    );

    // 陈旧详情面板必须随之关闭，不得继续展示已不在列表中的提案正文。
    await waitFor(() => expect(screen.queryByRole("region", { name: "提案详情" })).toBeNull());
    expect(screen.queryByText("补丁正文预览")).toBeNull();
    view.unmount();
  });
});

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}
