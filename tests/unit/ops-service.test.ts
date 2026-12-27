/**
 * 工作台运维服务单测（FR-58/FR-59）：提案详情投影、知识包管理委派、编译概览与只读预览。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { createOpsServices } from "../../src/host/ops-service";
import { UiOpError } from "../../src/host/ops-errors";
import type { ProposalRecord } from "../../src/contracts/ports";
import type { CompileResult } from "../../src/engines/compiler-types";
import type { PacksDto } from "../../src/shared/ops-dto";

const NOW = new Date("2026-12-22T08:00:00.000Z");

function proposal(over: Record<string, unknown> = {}): ProposalRecord {
  const patch = {
    operation: "create",
    title: "部署指南",
    type: "concept",
    aliases: ["deploy"],
    tags: ["ops", "deploy"],
    summary: "部署步骤",
    body: "第一行\r\n\r\n\r\n\r\n正文\u0007内容",
    sources: ["s1"],
  };
  return {
    proposalId: "p-abcdef123456",
    kind: "page",
    targetPageId: "deploy-guide",
    kbId: "general",
    baseSha256: null,
    patch,
    sources: ["s1"],
    summary: "部署指南摘要",
    origin: "compile",
    originRef: "compile:1",
    status: "pending",
    createdAt: "2026-12-20T00:00:00.000Z",
    expiresAt: "2026-12-25T08:00:00.000Z",
    ...over,
  } as unknown as ProposalRecord;
}

function compileResult(over: Partial<CompileResult> = {}): CompileResult {
  return {
    ok: true,
    proposal: proposal(),
    validation: {
      ok: true,
      errors: [],
      warnings: [],
      relatedPageIds: [],
    },
    relatedPageIds: ["related-a"],
    degraded: false,
    ...over,
  } as unknown as CompileResult;
}

function makeDeps(over: Record<string, unknown> = {}) {
  const packsDto: PacksDto = { packs: [], audit: [], degraded: [] };
  const deps = {
    index: {
      getDocument: vi.fn(async (docId: string) =>
        docId === "doc-1"
          ? { docId: "doc-1", kbId: "general", sourceName: "部署.md", chunkCount: 2 }
          : docId === "doc-2"
            ? { docId: "doc-2", kbId: "project", sourceName: "项目.md", chunkCount: 1 }
            : null,
      ),
      listChunks: vi.fn(async () => [
        { chunkId: 0, text: "a" },
        { chunkId: 1, text: "b" },
      ]),
      listDocuments: vi.fn(async () => [
        {
          docId: "doc-2",
          kbId: "project",
          sourceName: "项目.md",
          chunkCount: 1,
          sourceType: "file",
        },
        {
          docId: "doc-1",
          kbId: "general",
          sourceName: "raw.md",
          chunkCount: 2,
          sourceType: "pack",
          sourceMeta: { pageTitle: "部署手册" },
        },
      ]),
    },
    wiki: { getPage: vi.fn(async (id: string) => (id === "deploy-guide" ? { pageId: id } : null)) },
    proposals: {
      get: vi.fn(async (id: string) => (id === "p-abcdef123456" ? proposal() : null)),
      listAll: vi.fn(async () => [
        proposal(),
        proposal({ proposalId: "p-old11111", createdAt: "2026-12-01T00:00:00.000Z" }),
        proposal({ proposalId: "p-new22222", createdAt: "2026-12-21T00:00:00.000Z" }),
        proposal({
          proposalId: "p-other333",
          kbId: "project",
          patch: { ...proposal().patch, kbId: "project" },
        }),
        proposal({ proposalId: "p-manual44", origin: "memory_save" }),
      ]),
    },
    compiler: {
      compileFromChunks: vi.fn(async () => compileResult()),
      compile: vi.fn(async () => compileResult()),
    },
    errorBook: { openCount: vi.fn(() => 2) },
    storage: {
      packsSnapshot: vi.fn(async () => packsDto),
      managePack: vi.fn(async () => packsDto),
    },
    knownKbIds: () => ["general", "project", "experience"],
    defaultKbId: () => "general",
    llmEnabled: () => false,
    now: () => NOW,
    degraded: () => ["schema"],
    ...over,
  };
  return deps;
}

async function expectOpError(fn: () => Promise<unknown>, code: string, status: number) {
  try {
    await fn();
    expect.unreachable("expected UiOpError");
  } catch (err) {
    expect(err).toBeInstanceOf(UiOpError);
    expect((err as UiOpError).code).toBe(code);
    expect((err as UiOpError).status).toBe(status);
  }
}

describe("ops service: proposalDetail", () => {
  it("rejects invalid id and missing proposal with stable codes", async () => {
    const svc = createOpsServices(makeDeps() as never);
    await expectOpError(() => svc.proposalDetail("../etc"), "invalid_proposal_id", 400);
    await expectOpError(() => svc.proposalDetail("p-missing"), "proposal_not_found", 404);
  });

  it("projects cleaned/truncated detail with expiry and target existence", async () => {
    const longBody = "正文".repeat(7000);
    const rec = proposal({ patch: { ...proposal().patch, body: longBody } });
    const deps = makeDeps();
    (deps.proposals.get as ReturnType<typeof vi.fn>).mockResolvedValue(rec);
    const svc = createOpsServices(deps as never);
    const dto = await svc.proposalDetail(" p-abcdef123456 ");
    expect(dto.proposalId).toBe("p-abcdef123456");
    expect(dto.expired).toBe(false);
    expect(dto.daysRemaining).toBe(3);
    expect(dto.targetPageExists).toBe(true);
    expect(dto.patch.bodyPreview).toContain("…");
    expect(dto.patch.bodyTruncated).toBe(true);
    expect(dto.kbId).toBe("general");
    expect(dto.degraded).toEqual(["schema"]);

    const short = await createOpsServices(makeDeps() as never).proposalDetail("p-abcdef123456");
    expect(short.patch.bodyPreview).not.toContain("\u0007");
    expect(short.patch.bodyPreview).toContain("第一行\n\n正文内容");
    expect(short.patch.bodyTruncated).toBe(false);
  });

  it("marks expired pending proposals and respects passing expiry", async () => {
    const rec = proposal({
      expiresAt: "2026-12-22T07:00:00.000Z",
      status: "pending",
    });
    const deps = makeDeps();
    (deps.proposals.get as ReturnType<typeof vi.fn>).mockResolvedValue(rec);
    const dto = await createOpsServices(deps as never).proposalDetail("p-abcdef123456");
    expect(dto.expired).toBe(true);
    expect(dto.daysRemaining).toBe(0);
  });

  it("rejects corrupt or kbId-conflicting records and treats invalid expiry as expired", async () => {
    const corruptDeps = makeDeps();
    (corruptDeps.proposals.get as ReturnType<typeof vi.fn>).mockResolvedValue({
      proposalId: "p-abcdef123456",
    });
    await expectOpError(
      () => createOpsServices(corruptDeps as never).proposalDetail("p-abcdef123456"),
      "proposal_corrupt",
      400,
    );

    const conflictDeps = makeDeps();
    (conflictDeps.proposals.get as ReturnType<typeof vi.fn>).mockResolvedValue(
      proposal({
        kbId: "general",
        patch: { ...proposal().patch, kbId: "project" },
      }),
    );
    await expectOpError(
      () => createOpsServices(conflictDeps as never).proposalDetail("p-abcdef123456"),
      "proposal_corrupt",
      400,
    );

    const invalidExpiry = makeDeps();
    (invalidExpiry.proposals.get as ReturnType<typeof vi.fn>).mockResolvedValue(
      proposal({ status: "pending", expiresAt: "not-a-date" }),
    );
    const dto = await createOpsServices(invalidExpiry as never).proposalDetail("p-abcdef123456");
    expect(dto.expired).toBe(true);
    expect(dto.daysRemaining).toBe(0);
  });
});

describe("ops service: packs", () => {
  it("delegates snapshot and validates managePack body", async () => {
    const deps = makeDeps();
    const svc = createOpsServices(deps as never);
    await svc.packs();
    expect(deps.storage.packsSnapshot).toHaveBeenCalledTimes(1);
    await expectOpError(
      () => svc.managePack({ action: "delete", packId: "anic-wiki.starter" }),
      "invalid_pack_action",
      400,
    );
    await expectOpError(
      () => svc.managePack({ action: "disable", packId: "x" }),
      "invalid_pack_action",
      400,
    );
    await expectOpError(
      () => svc.managePack({ action: "disable", packId: "anic-wiki.starter", extra: 1 }),
      "invalid_pack_action",
      400,
    );
    await svc.managePack({ action: "disable", packId: "anic-wiki.starter" });
    expect(deps.storage.managePack).toHaveBeenCalledWith("disable", "anic-wiki.starter");
  });
});

describe("ops service: compileOverview", () => {
  it("rejects unknown kb and aggregates docs/recent proposals", async () => {
    const svc = createOpsServices(makeDeps() as never);
    await expectOpError(() => svc.compileOverview("nope"), "unknown_kb", 400);
    const dto = await svc.compileOverview(undefined);
    expect(dto.kbId).toBe("general");
    expect(dto.llmEnabled).toBe(false);
    expect(dto.errorBookOpen).toBe(2);
    expect(dto.degraded).toEqual(["schema"]);
    expect(dto.documents).toEqual([
      { docId: "doc-1", title: "部署手册", kbId: "general", sourceType: "pack", chunkCount: 2 },
    ]);
    expect(dto.recentProposals.map((p) => p.proposalId)).toEqual([
      "p-new22222",
      "p-abcdef123456",
      "p-old11111",
    ]);
    expect(dto.truncated).toBe(false);
  });

  it("truncates at 60 docs and filters by kb", async () => {
    const deps = makeDeps();
    const docs = Array.from({ length: 65 }, (_, idx) => ({
      docId: `doc-${String(idx).padStart(4, "0")}`,
      kbId: "general",
      sourceName: `文件 ${idx}`,
      chunkCount: 1,
      sourceType: "file",
    }));
    (deps.index.listDocuments as ReturnType<typeof vi.fn>).mockResolvedValue(docs);
    const dto = await createOpsServices(deps as never).compileOverview("general");
    expect(dto.documents).toHaveLength(60);
    expect(dto.truncated).toBe(true);
  });
});

describe("ops service: compilePreview", () => {
  it("rejects malformed requests and missing docs", async () => {
    const deps = makeDeps();
    const svc = createOpsServices(deps as never);
    await expectOpError(() => svc.compilePreview({}), "invalid_body", 400);
    await expectOpError(
      () => svc.compilePreview({ docId: "doc-1", extra: true }),
      "invalid_body",
      400,
    );
    await expectOpError(() => svc.compilePreview({ summary: "   " }), "invalid_body", 400);
    await expectOpError(() => svc.compilePreview({ docId: "missing" }), "document_not_found", 404);
    await expectOpError(
      () => svc.compilePreview({ docId: "doc-2", kb: "general" }),
      "document_not_found",
      404,
    );
  });

  it("runs doc/chunk preview with preview=true and projects draft", async () => {
    const deps = makeDeps();
    const svc = createOpsServices(deps as never);
    const dto = await svc.compilePreview({
      docId: "doc-1",
      kb: "general",
      summary: "补充说明",
      title: "新标题",
      tags: ["a"],
    });
    expect(deps.compiler.compileFromChunks).toHaveBeenCalledTimes(1);
    const arg = (deps.compiler.compileFromChunks as ReturnType<typeof vi.fn>).mock
      .calls[0]![0] as Record<string, unknown>;
    expect(arg).toMatchObject({
      docId: "doc-1",
      chunkIds: [0, 1],
      kbId: "general",
      preview: true,
      title: "新标题",
    });
    expect(dto.ok).toBe(true);
    expect(dto.draft?.relatedPageIds).toEqual(["related-a"]);
    expect(dto.draft?.bodyPreview).toContain("正文内容");
    expect(dto.draft?.bodyTruncated).toBe(false);
  });

  it("uses explicit chunkIds, summary-only compile and maps errors", async () => {
    const deps = makeDeps();
    const failing = compileResult({
      ok: false,
      proposal: null,
      validation: {
        ok: false,
        errors: [{ errorType: "missing_sources", pageId: "p", detail: "缺少来源" }],
        warnings: [],
        relatedPageIds: [],
      },
      relatedPageIds: [],
      degraded: true,
    } as unknown as CompileResult);
    (deps.compiler.compileFromChunks as ReturnType<typeof vi.fn>).mockResolvedValueOnce(failing);
    const svc = createOpsServices(deps as never);
    const bad = await svc.compilePreview({ docId: "doc-1", chunkIds: [1, 1, 2] });
    expect(bad.ok).toBe(false);
    expect(bad.draft).toBeNull();
    expect(bad.errors).toEqual([{ errorType: "missing_sources", pageId: "p", detail: "缺少来源" }]);
    expect(bad.degraded).toContain("preview_degraded");
    expect(
      (deps.compiler.compileFromChunks as ReturnType<typeof vi.fn>).mock.calls[0]![0],
    ).toMatchObject({ chunkIds: [1, 2] });

    await svc.compilePreview({ summary: "仅摘要预览内容" });
    expect(deps.compiler.compile).toHaveBeenCalledWith(
      expect.objectContaining({ summary: "仅摘要预览内容", kbId: "general", preview: true }),
    );
  });

  it("rejects doc without chunks", async () => {
    const deps = makeDeps();
    (deps.index.listChunks as ReturnType<typeof vi.fn>).mockResolvedValue([]);
    await expectOpError(
      () => createOpsServices(deps as never).compilePreview({ docId: "doc-1" }),
      "chunk_not_found",
      404,
    );
  });
});

describe("ops service: maintenance delegation", () => {
  const snapshot = {
    mode: "git" as const,
    capabilities: { rebuild: true, commit: true, sync: true, backup: true },
    audit: [],
    degraded: [],
  };
  const runResult = {
    ok: true,
    action: "backup" as const,
    ts: NOW.toISOString(),
    durationMs: 5,
    detail: "已生成备份",
    maintenance: snapshot,
  };

  it("forwards validated maintenance actions and rejects invalid bodies", async () => {
    const maintenance = {
      snapshot: vi.fn(async () => snapshot),
      run: vi.fn(async () => runResult),
    };
    const svc = createOpsServices(makeDeps({ maintenance }) as never);
    expect(await svc.maintenance?.()).toEqual(snapshot);
    expect(await svc.runMaintenance?.({ action: "backup" })).toEqual(runResult);
    expect(maintenance.run).toHaveBeenCalledWith("backup");
    await expectOpError(
      () => svc.runMaintenance!({ action: "restore" }),
      "invalid_maintenance_action",
      400,
    );
    await expectOpError(
      () => svc.runMaintenance!({ action: "backup", extra: true }),
      "invalid_maintenance_action",
      400,
    );
    expect(maintenance.run).toHaveBeenCalledTimes(1);
  });

  it("omits maintenance methods when service is not wired (old host compatibility)", () => {
    const svc = createOpsServices(makeDeps() as never);
    expect("maintenance" in svc).toBe(false);
    expect("runMaintenance" in svc).toBe(false);
  });
});
