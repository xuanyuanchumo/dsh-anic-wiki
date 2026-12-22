/**
 * 运维 Web 路由单测：提案详情、知识包管理、编译概览/预览的 GET/POST、同源写校验与错误码。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createUiHandler, type UiDataServices } from "../../src/host/web-routes";
import { UiOpError } from "../../src/host/ops-errors";

let server: Server | undefined;
afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
});

const DETAIL = {
  proposalId: "p-abcdef12",
  kind: "page",
  status: "pending",
  origin: "compile",
  targetPageId: "deploy",
  summary: "s",
  createdAt: "2026-12-20T00:00:00.000Z",
  expiresAt: "2026-12-25T00:00:00.000Z",
  expired: false,
  daysRemaining: 3,
  baseSha256: null,
  sources: [],
  targetPageExists: false,
  degraded: [],
  patch: {
    operation: "create",
    title: "T",
    type: "concept",
    summary: "",
    bodyPreview: "body",
    bodyTruncated: false,
    tags: [],
    aliases: [],
    sources: [],
  },
};
const PACKS = { packs: [], audit: [], degraded: [] };
const MAINTENANCE = {
  mode: "git",
  capabilities: { rebuild: true, commit: true, sync: true, backup: true },
  audit: [],
  degraded: [],
};
const MAINTENANCE_RUN = {
  ok: true,
  action: "rebuild",
  ts: "2026-12-22T08:00:00.000Z",
  durationMs: 3,
  detail: "快照重建完成",
  maintenance: MAINTENANCE,
};

function baseServices(overrides: Record<string, unknown> = {}) {
  return {
    status: vi.fn(async () => ({}) as never),
    search: vi.fn(),
    recall: vi.fn(),
    proposals: vi.fn(),
    kb: vi.fn(),
    health: vi.fn(async () => ({}) as never),
    settings: vi.fn(),
    updateConfig: vi.fn(),
    switchModel: vi.fn(),
    feedback: vi.fn(),
    listFeedback: vi.fn(),
    proposalDetail: vi.fn(async (id: string) => ({ ...DETAIL, proposalId: id })),
    packs: vi.fn(async () => PACKS),
    managePack: vi.fn(async () => PACKS),
    compileOverview: vi.fn(async (kb?: string) => ({ kbId: kb ?? "general" })),
    compilePreview: vi.fn(async () => ({ ok: true, draft: null, errors: [], degraded: [] })),
    maintenance: vi.fn(async () => MAINTENANCE),
    runMaintenance: vi.fn(async () => MAINTENANCE_RUN),
    ...overrides,
  };
}

async function start(services: unknown): Promise<string> {
  const handler = createUiHandler(services as UiDataServices, () => true, "/api/anic-wiki");
  server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}`;
}

const WRITE_HEADERS = {
  "content-type": "application/json",
  "x-anic-wiki-request": "1",
};

describe("web console ops routes", () => {
  it("serves proposal detail, packs and compile overview via GET", async () => {
    const services = baseServices();
    const base = await start(services);
    const detail = await fetch(`${base}/api/anic-wiki/proposal?proposalId=p-abcdef12`);
    expect(detail.status).toBe(200);
    expect(detail.headers.get("cache-control")).toBe("no-store");
    expect((await detail.json()).proposalId).toBe("p-abcdef12");
    expect(services.proposalDetail).toHaveBeenCalledWith("p-abcdef12");

    const missing = await fetch(`${base}/api/anic-wiki/proposal`);
    expect(missing.status).toBe(400);
    expect(await missing.json()).toEqual({ error: "invalid_proposal_id" });

    const packs = await fetch(`${base}/api/anic-wiki/packs`);
    expect(packs.status).toBe(200);
    expect(await packs.json()).toEqual(PACKS);

    const compile = await fetch(`${base}/api/anic-wiki/compile?kb=project`);
    expect(compile.status).toBe(200);
    expect(services.compileOverview).toHaveBeenCalledWith("project");
  });

  it("maps UiOpError and missing ops services to stable status codes", async () => {
    const services = baseServices({
      proposalDetail: vi.fn(async () => {
        throw new UiOpError("proposal_not_found", "missing", "retry", 404);
      }),
    });
    const base = await start(services);
    const nf = await fetch(`${base}/api/anic-wiki/proposal?proposalId=p-missing1`);
    expect(nf.status).toBe(404);
    expect(await nf.json()).toEqual({ error: "proposal_not_found" });

    const noOps = await start(
      baseServices({
        proposalDetail: undefined,
        packs: undefined,
        managePack: undefined,
        compileOverview: undefined,
        compilePreview: undefined,
      }),
    );
    for (const path of ["proposal?proposalId=p-abcdef12", "packs", "compile"]) {
      const res = await fetch(`${noOps}/api/anic-wiki/${path}`);
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(["ops_unavailable", "packs_unavailable", "compile_unavailable"]).toContain(body.error);
    }
  });

  it("enforces same-origin write header and JSON content type for POST /packs", async () => {
    const services = baseServices();
    const base = await start(services);
    const body = JSON.stringify({ action: "disable", packId: "anic-wiki.starter" });
    const noHeader = await fetch(`${base}/api/anic-wiki/packs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(noHeader.status).toBe(403);
    expect(await noHeader.json()).toEqual({ error: "forbidden_write" });

    const wrongType = await fetch(`${base}/api/anic-wiki/packs`, {
      method: "POST",
      headers: { ...WRITE_HEADERS, "content-type": "text/plain" },
      body,
    });
    expect(wrongType.status).toBe(415);

    const ok = await fetch(`${base}/api/anic-wiki/packs`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body,
    });
    expect(ok.status).toBe(200);
    expect(services.managePack).toHaveBeenCalledWith({
      action: "disable",
      packId: "anic-wiki.starter",
    });
    expect(await ok.json()).toEqual(PACKS);
  });

  it("serves maintenance snapshot via GET and runs whitelisted actions via POST", async () => {
    const services = baseServices();
    const base = await start(services);
    const snap = await fetch(`${base}/api/anic-wiki/maintenance`);
    expect(snap.status).toBe(200);
    expect(await snap.json()).toEqual(MAINTENANCE);
    expect(services.maintenance).toHaveBeenCalledTimes(1);

    const noHeader = await fetch(`${base}/api/anic-wiki/maintenance`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "rebuild" }),
    });
    expect(noHeader.status).toBe(403);
    expect(await noHeader.json()).toEqual({ error: "forbidden_write" });

    const ok = await fetch(`${base}/api/anic-wiki/maintenance`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify({ action: "rebuild" }),
    });
    expect(ok.status).toBe(200);
    expect(services.runMaintenance).toHaveBeenCalledWith({ action: "rebuild" });
    expect(await ok.json()).toEqual(MAINTENANCE_RUN);

    const rejecting = await start(
      baseServices({
        runMaintenance: vi.fn(async () => {
          throw new UiOpError("invalid_maintenance_action", "bad", "fix", 400);
        }),
      }),
    );
    const invalid = await fetch(`${rejecting}/api/anic-wiki/maintenance`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify({ action: "migrate" }),
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: "invalid_maintenance_action" });
  });

  it("returns 503 when maintenance service is missing on old hosts", async () => {
    const base = await start(baseServices({ maintenance: undefined, runMaintenance: undefined }));
    const get = await fetch(`${base}/api/anic-wiki/maintenance`);
    expect(get.status).toBe(503);
    expect(await get.json()).toEqual({ error: "maintenance_unavailable" });
    const post = await fetch(`${base}/api/anic-wiki/maintenance`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify({ action: "backup" }),
    });
    expect(post.status).toBe(503);
    expect(await post.json()).toEqual({ error: "maintenance_unavailable" });
  });

  it("forwards POST /compile/preview and rejects invalid JSON body", async () => {
    const services = baseServices();
    const base = await start(services);
    const ok = await fetch(`${base}/api/anic-wiki/compile/preview`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify({ docId: "doc-abc", chunkIds: [0, 1] }),
    });
    expect(ok.status).toBe(200);
    expect(services.compilePreview).toHaveBeenCalledWith({ docId: "doc-abc", chunkIds: [0, 1] });
    expect(await ok.json()).toEqual({ ok: true, draft: null, errors: [], degraded: [] });

    const bad = await fetch(`${base}/api/anic-wiki/compile/preview`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: "{bad",
    });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "invalid_json" });
  });
});
