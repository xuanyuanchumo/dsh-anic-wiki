/**
 * 第十轮（FR-72）运维服务知识库归属口径回归：
 * 编译概览/预览与浏览、检索、学习辅助共用 documentKnowledgeBaseId 归一化；
 * 最近编译提案与审批重放共用 proposalKbId（patch.kbId 优先），磁盘损坏记录不抛异常。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { createOpsServices } from "../../src/host/ops-service";
import { UiOpError } from "../../src/host/ops-errors";
import type { CompileResult } from "../../src/engines/compiler-types";

function okResult(): CompileResult {
  return {
    ok: true,
    proposal: null,
    validation: { ok: true, errors: [], warnings: [], relatedPageIds: [] },
    relatedPageIds: [],
    degraded: false,
  } as unknown as CompileResult;
}

function build(
  overrides: {
    docs?: unknown[];
    proposals?: unknown[];
    getDocument?: (docId: string) => unknown;
  } = {},
) {
  const compileFromChunks = vi.fn(async (_req: { kbId?: string; docId?: string }) => okResult());
  const docs = overrides.docs ?? [];
  const proposals = overrides.proposals ?? [];
  const deps = {
    index: {
      getDocument: vi.fn(async (docId: string) =>
        overrides.getDocument
          ? overrides.getDocument(docId)
          : (docs.find((d) => (d as { docId?: string }).docId === docId) ?? null),
      ),
      listChunks: vi.fn(async () => [{ chunkId: 0, text: "a" }]),
      listDocuments: vi.fn(async () => docs),
    },
    wiki: { getPage: vi.fn(async () => null) },
    proposals: {
      get: vi.fn(async () => null),
      listAll: vi.fn(async () => proposals),
    },
    compiler: { compileFromChunks, compile: vi.fn(async () => okResult()) },
    errorBook: { openCount: vi.fn(() => 0) },
    storage: {
      packsSnapshot: vi.fn(async () => ({ packs: [], audit: [], degraded: [] })),
      managePack: vi.fn(async () => ({ packs: [], audit: [], degraded: [] })),
    },
    knownKbIds: () => ["general", "project", "experience"],
    defaultKbId: () => "general",
    llmEnabled: () => false,
    now: () => new Date("2026-12-27T08:00:00.000Z"),
    degraded: () => [],
  };
  return { svc: createOpsServices(deps as never), compileFromChunks };
}

function compileProposal(id: string, kbId?: string, patchKbId?: string): unknown {
  const patch: Record<string, unknown> = {
    operation: "create",
    title: "页面",
    type: "concept",
    aliases: [],
    tags: [],
    summary: "",
    body: "",
    sources: [],
  };
  if (patchKbId) patch.kbId = patchKbId;
  return {
    proposalId: id,
    kind: "page",
    targetPageId: `page-${id}`,
    ...(kbId ? { kbId } : {}),
    baseSha256: null,
    patch,
    sources: [],
    summary: "摘要",
    origin: "compile",
    originRef: `compile:${id}`,
    status: "pending",
    createdAt: "2026-12-26T00:00:00.000Z",
    expiresAt: "2026-12-29T00:00:00.000Z",
  };
}

describe("ops service KB attribution parity (FR-72)", () => {
  it("normalizes document kbId and sourceType the same way as browse/search/study", async () => {
    const { svc, compileFromChunks } = build({
      docs: [
        {
          docId: "doc-upper",
          kbId: " General ",
          sourceName: "大小写遗留.md",
          chunkCount: 1,
          sourceType: "pack",
        },
        {
          docId: "doc-project",
          kbId: "project",
          sourceName: "项目.md",
          chunkCount: 1,
          sourceType: "md",
        },
        {
          docId: "doc-alien",
          kbId: "team-old",
          sourceName: "已下线库.md",
          chunkCount: 1,
          sourceType: "file",
        },
      ],
    });

    const general = await svc.compileOverview("general");
    expect(general.documents.map((d) => d.docId)).toEqual(["doc-upper"]);
    expect(general.documents[0]!.sourceType).toBe("pack");
    const project = await svc.compileOverview("project");
    expect(project.documents.map((d) => d.docId)).toEqual(["doc-project"]);

    // 编译预览与概览同口径：归一化后属于 general 的文档可预览，而非按原始大小写判 404
    const preview = await svc.compilePreview({ docId: "doc-upper", kb: "general" });
    expect(preview.ok).toBe(true);
    expect(compileFromChunks).toHaveBeenCalledTimes(1);
    expect((compileFromChunks.mock.calls[0]![0] as { kbId: string }).kbId).toBe("general");
    await expect(svc.compilePreview({ docId: "doc-upper", kb: "project" })).rejects.toMatchObject({
      code: "document_not_found",
    });
    await expect(svc.compilePreview({ docId: "doc-alien", kb: "general" })).rejects.toMatchObject({
      code: "document_not_found",
    });
  });

  it("attributes recent compile proposals with proposalKbId and tolerates corrupt records", async () => {
    const { svc } = build({
      proposals: [
        compileProposal("p-conflict", "general", "project"),
        compileProposal("p-patchonly", undefined, "project"),
        { ...(compileProposal("p-nopatch", "general") as object), patch: undefined },
        compileProposal("p-general", "general"),
      ],
    });

    const general = await svc.compileOverview("general");
    expect(general.recentProposals.map((p) => p.proposalId).sort()).toEqual([
      "p-general",
      "p-nopatch",
    ]);
    const project = await svc.compileOverview("project");
    expect(project.recentProposals.map((p) => p.proposalId).sort()).toEqual([
      "p-conflict",
      "p-patchonly",
    ]);
  });

  it("keeps stable UiOpError for unknown kb on overview", async () => {
    const { svc } = build();
    await expect(svc.compileOverview("nope")).rejects.toBeInstanceOf(UiOpError);
  });
});
