// @vitest-environment node
/**
 * Runtime UI 统一检索与分页回归（v0.14.0）：
 * 统一检索合并 Wiki 命中/证据分页、召回按 route/kb 筛选分页、提案按 status/kind/kb 筛选分页、
 * /kb 分类筛选与 /compile 分页参数转发。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { ProposalRecord } from "../../src/contracts/ports";
import type { RecallTraceItem } from "../../src/shared/dto";
import type { ConsoleService } from "../../src/host/console-service";
import { mountRuntimeUiRoutes, type RuntimeUiDeps } from "../../src/host/runtime-ui";

let server: Server | undefined;
let dispose: (() => void) | undefined;

afterEach(async () => {
  dispose?.();
  dispose = undefined;
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
});

function trace(
  traceId: string,
  route: "evidence" | "wiki" | "both" | "none",
  kbScope?: string[],
): RecallTraceItem {
  return {
    traceId,
    sessionHash: "session-hash",
    turn: 1,
    route,
    reason: "测试",
    latencyMs: 12,
    tokens: { evidence: 1, wiki: 1, total: 2 },
    droppedIds: [],
    degraded: false,
    createdAt: "2026-12-20T00:00:00.000Z",
    ...(kbScope ? { kbScope } : {}),
  };
}

function proposal(
  id: string,
  kbId: string,
  overrides: Partial<ProposalRecord> = {},
): ProposalRecord {
  return {
    proposalId: id,
    kind: "page",
    targetPageId: `page-${id}`,
    baseSha256: null,
    patch: {
      operation: "create",
      title: `标题 ${id}`,
      type: "concept",
      aliases: [],
      tags: [],
      summary: "摘要",
      body: "## Key Facts\n\n- 事实\n",
      sources: [],
      kbId,
    },
    sources: [],
    summary: "摘要",
    origin: "compile",
    originRef: "test",
    status: "pending",
    createdAt: "2026-12-20T00:00:00.000Z",
    expiresAt: "2026-12-27T00:00:00.000Z",
    kbId,
    ...overrides,
  } as ProposalRecord;
}

async function startRuntime(deps: Partial<RuntimeUiDeps>): Promise<string> {
  let handler: ((req: unknown, res: unknown) => unknown) | undefined;
  const webServer = {
    register: (route: { handler: (req: unknown, res: unknown) => unknown }) => {
      handler = route.handler;
      return () => {
        handler = undefined;
      };
    },
  };
  const ctx = {
    get: (name: string) => (name === "webServer" ? webServer : undefined),
    on: () => () => undefined,
  };
  const consoleService = {
    getKnowledgeBaseDetail: vi.fn(async () => ({ kb: { id: "general" } })),
    getKnowledgeBasePageDetail: vi.fn(),
    getKnowledgeBaseDocumentDetail: vi.fn(),
    studyKnowledgeBasePage: vi.fn(),
  } as unknown as ConsoleService;
  const full: RuntimeUiDeps = {
    ctx,
    logger: {},
    routePrefix: () => "/api/anic-wiki",
    enabled: () => true,
    knownKbIds: () => ["general", "project", "experience"],
    status: async () => ({ ok: "status" }) as never,
    maxSearchResults: () => 10,
    recall: {
      searchEvidence: vi.fn(async () => ({
        dto: { items: [], truncated: false, degradedReasons: [] },
      })),
      searchWiki: vi.fn(async () => ({ items: [], total: 0 })),
      listTraces: vi.fn(() => []),
    },
    proposals: {
      listAll: vi.fn(async () => []),
      metadataForUi: vi.fn(async (_limit, all) => all as never),
    },
    consoleService,
    ...deps,
  };
  dispose = mountRuntimeUiRoutes(full);
  server = createServer((req, res) => {
    if (handler) void handler(req, res);
    else {
      res.statusCode = 404;
      res.end();
    }
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

describe("runtime UI unified search and pagination", () => {
  it("merges wiki hits with evidence and computes hasNext from either stream", async () => {
    const searchEvidence = vi.fn(async () => ({
      dto: { items: [], truncated: false, degradedReasons: [] },
    }));
    const searchWiki = vi.fn(async () => ({
      items: [{ pageId: "p-1", title: "预算", type: "concept", summary: "说明", score: 0.9 }],
      total: 5,
    }));
    const base = await startRuntime({
      recall: {
        searchEvidence,
        searchWiki,
        listTraces: () => [],
      } as RuntimeUiDeps["recall"],
    });
    const res = await fetch(
      `${base}/api/anic-wiki/search?q=${encodeURIComponent("预算")}&limit=3&page=2&kb=general&sourceType=web`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      wikiItems: Array<{ pageId: string; kbId?: string; type: string }>;
      wikiTotal: number;
      pagination: { page: number; pageSize: number; hasPrev: boolean; hasNext: boolean };
    };
    expect(searchEvidence).toHaveBeenCalledWith("预算", {
      topK: 3,
      offset: 3,
      mode: "auto",
      kbIds: ["general"],
      sourceTypes: ["web"],
    });
    expect(searchWiki).toHaveBeenCalledWith("预算", {
      topK: 3,
      offset: 3,
      kbIds: ["general"],
    });
    expect(body.wikiTotal).toBe(5);
    expect(body.wikiItems[0]).toMatchObject({ pageId: "p-1", kbId: "general", type: "concept" });
    expect(body.pagination).toEqual({
      page: 2,
      pageSize: 3,
      hasPrev: true,
      hasNext: true,
    });
  });

  it("filters and paginates recall traces server-side and excludes legacy unscoped traces from non-general kb", async () => {
    const listTraces = vi.fn(() => [
      trace("w1", "wiki", ["project"]),
      trace("w2", "wiki", ["project"]),
      trace("w3", "wiki", ["project"]),
      trace("general-wiki", "wiki", ["general"]),
      trace("legacy-wiki", "wiki"),
      trace("project-evidence", "evidence", ["project"]),
    ]);
    const base = await startRuntime({
      recall: { searchEvidence: vi.fn(), listTraces } as RuntimeUiDeps["recall"],
    });
    const res = await fetch(`${base}/api/anic-wiki/recall?limit=2&page=1&route=wiki&kb=project`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: Array<{ traceId: string }>;
      pagination: {
        page: number;
        total: number;
        totalPages: number;
        hasPrev: boolean;
        hasNext: boolean;
      };
    };
    expect(listTraces).toHaveBeenCalledWith(100, 0);
    expect(body.items.map((t) => t.traceId)).toEqual(["w1", "w2"]);
    expect(body.pagination).toMatchObject({
      page: 1,
      pageSize: 2,
      total: 3,
      totalPages: 2,
      hasPrev: false,
      hasNext: true,
    });
  });

  it("filters and paginates proposals server-side before metadata projection", async () => {
    const all = [
      proposal("p1", "general"),
      proposal("p2", "general"),
      proposal("p3", "general"),
      proposal("p4", "general", { kind: "repair" }),
      proposal("p5", "general", { status: "committed" }),
      proposal("p6", "project"),
    ];
    const metadataForUi = vi.fn(async (limit: number, list: ProposalRecord[]) =>
      list.slice(0, limit).map((p) => ({
        proposalId: p.proposalId,
        kind: p.kind,
        targetPageId: p.targetPageId,
        origin: p.origin,
        status: p.status,
        summary: p.summary,
        createdAt: p.createdAt,
        sources: p.sources,
        kbId: p.kbId,
      })),
    );
    const base = await startRuntime({
      proposals: {
        listAll: vi.fn(async () => all),
        metadataForUi: metadataForUi as RuntimeUiDeps["proposals"]["metadataForUi"],
      },
    });
    const res = await fetch(
      `${base}/api/anic-wiki/proposals?limit=2&page=2&status=pending&kind=page&kb=general`,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: Array<{ proposalId: string }>;
      truncated: boolean;
      pagination: {
        page: number;
        pageSize: number;
        total: number;
        totalPages: number;
        hasPrev: boolean;
        hasNext: boolean;
      };
    };
    expect(body.items.map((p) => p.proposalId)).toEqual(["p3"]);
    expect(metadataForUi).toHaveBeenCalledTimes(1);
    expect(metadataForUi.mock.calls[0]?.[0]).toBe(2);
    expect((metadataForUi.mock.calls[0]?.[1] ?? []).map((p) => p.proposalId)).toEqual(["p3"]);
    expect(body.pagination).toMatchObject({
      page: 2,
      pageSize: 2,
      total: 3,
      totalPages: 2,
      hasPrev: true,
      hasNext: false,
    });
    expect(body.truncated).toBe(true);
  });

  it("forwards classification filters and compile pagination parameters", async () => {
    const getKnowledgeBaseDetail = vi.fn(async () => ({ kb: { id: "general" } }));
    const compileOverview = vi.fn(async () => ({ kbId: "project", documents: [] }));
    const base = await startRuntime({
      consoleService: { getKnowledgeBaseDetail } as unknown as ConsoleService,
      ops: { compileOverview: compileOverview as never },
    });

    const kbRes = await fetch(
      `${base}/api/anic-wiki/kb?kb=general&limit=5&page=2&docPage=3&pageType=concept&docType=web`,
    );
    expect(kbRes.status).toBe(200);
    expect(getKnowledgeBaseDetail).toHaveBeenCalledWith("general", 5, 2, 3, {
      pageType: "concept",
      documentSourceType: "web",
    });

    const invalidRes = await fetch(`${base}/api/anic-wiki/kb?kb=general&pageType=bogus`);
    expect(invalidRes.status).toBe(400);

    const compileRes = await fetch(`${base}/api/anic-wiki/compile?kb=project&page=2&limit=20`);
    expect(compileRes.status).toBe(200);
    expect(compileOverview).toHaveBeenCalledWith("project", 2, 20);

    compileOverview.mockClear();
    const legacyRes = await fetch(`${base}/api/anic-wiki/compile?kb=project`);
    expect(legacyRes.status).toBe(200);
    expect(compileOverview).toHaveBeenCalledWith("project");
  });
});
