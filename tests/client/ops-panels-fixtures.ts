// @vitest-environment jsdom
/**
 * 运维扩展视图测试夹具：提案、提案详情、召回追踪与知识包 DTO 样例。
 */
import type { ProposalDto, RecallTraceDto } from "../../src/shared/dto";
import type { PacksDto, ProposalDetailDto } from "../../src/shared/ops-dto";

export const proposals: ProposalDto = {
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

export const detail: ProposalDetailDto = {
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

export const recall: RecallTraceDto = {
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

export const packs: PacksDto = {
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
