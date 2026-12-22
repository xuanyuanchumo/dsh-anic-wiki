/**
 * 客户端运维 API 访问层测试（FR-58/FR-59）：路径/请求头/请求体校验/守卫与错误归一。
 */
import { describe, expect, it, vi } from "vite-plus/test";
import { createUiApi, UiApiError } from "../../src/client/api";
import { buildSubUiUrl } from "../../src/shared/ui-api";
import { WRITE_REQUEST_HEADER, WRITE_REQUEST_HEADER_VALUE } from "../../src/shared/settings";

function json(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
  );
}

const PACKS = { packs: [], audit: [], degraded: [] };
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
    bodyPreview: "b",
    bodyTruncated: false,
    tags: [],
    aliases: [],
    sources: [],
  },
};

describe("buildSubUiUrl", () => {
  it("builds safe relative sub paths and rejects unsafe ones", () => {
    expect(buildSubUiUrl("/api/anic-wiki", "/proposal", { proposalId: "p-1" })).toBe(
      "/api/anic-wiki/proposal?proposalId=p-1",
    );
    expect(buildSubUiUrl("//evil", "/compile/preview")).toBe("/api/anic-wiki/compile/preview");
    expect(() => buildSubUiUrl("/api/anic-wiki", "../evil")).toThrow();
    expect(() => buildSubUiUrl("/api/anic-wiki", "/packs?x=1")).toThrow();
    expect(() => buildSubUiUrl("/api/anic-wiki", "//evil")).toThrow();
  });
});

describe("createUiApi ops methods", () => {
  it("requests proposal detail, packs and compile overview with guards", async () => {
    const fetcher = vi.fn((url: string) => {
      if (url.includes("/proposal")) return json(DETAIL);
      if (url.includes("/compile")) {
        return json({
          kbId: "general",
          llmEnabled: false,
          documents: [],
          truncated: false,
          recentProposals: [],
          errorBookOpen: 0,
          degraded: [],
        });
      }
      return json(PACKS);
    });
    const api = createUiApi("/api/anic-wiki", fetcher);
    const detail = await api.proposalDetail(" p-abcdef12 ");
    expect(detail.proposalId).toBe("p-abcdef12");
    expect(fetcher).toHaveBeenCalledWith(
      "/api/anic-wiki/proposal?proposalId=p-abcdef12",
      expect.objectContaining({ method: "GET", credentials: "same-origin" }),
    );
    expect((await api.packs()).packs).toEqual([]);
    expect(fetcher).toHaveBeenLastCalledWith("/api/anic-wiki/packs", expect.anything());
    const overview = await api.compileOverview("general");
    expect(overview.kbId).toBe("general");
    expect(fetcher).toHaveBeenLastCalledWith(
      "/api/anic-wiki/compile?kb=general",
      expect.anything(),
    );

    await expect(api.proposalDetail("../bad")).rejects.toMatchObject({
      code: "AW_BAD_REQUEST",
    });
    await expect(api.proposalDetail("p-missing")).resolves.toMatchObject({
      proposalId: "p-abcdef12",
    });

    const mismatch = createUiApi("/api/anic-wiki", () => json({ nope: true }));
    await expect(mismatch.packs()).rejects.toMatchObject({ code: "AW_INTERNAL" });
  });

  it("posts controlled pack actions and compile previews with write header", async () => {
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (url.endsWith("/compile/preview")) {
        return json({ ok: true, draft: null, errors: [], degraded: [] });
      }
      if (init?.method === "POST") return json(PACKS);
      return json(PACKS);
    });
    const api = createUiApi("/api/anic-wiki", fetcher);
    await api.managePack({ action: "disable", packId: "anic-wiki.starter" });
    const packCall = fetcher.mock.calls[0]!;
    expect(packCall[0]).toBe("/api/anic-wiki/packs");
    expect((packCall[1] as RequestInit).method).toBe("POST");
    expect((packCall[1] as RequestInit).headers).toMatchObject({
      [WRITE_REQUEST_HEADER]: WRITE_REQUEST_HEADER_VALUE,
      "Content-Type": "application/json",
    });
    expect(JSON.parse((packCall[1] as RequestInit).body as string)).toEqual({
      action: "disable",
      packId: "anic-wiki.starter",
    });

    const preview = await api.compilePreview({ summary: "摘要预览" });
    expect(preview.ok).toBe(true);
    const previewCall = fetcher.mock.calls[1]!;
    expect(previewCall[0]).toBe("/api/anic-wiki/compile/preview");
    expect(JSON.parse((previewCall[1] as RequestInit).body as string)).toEqual({
      summary: "摘要预览",
    });

    await expect(
      api.managePack({ action: "delete", packId: "anic-wiki.starter" } as never),
    ).rejects.toBeInstanceOf(UiApiError);
    await expect(api.compilePreview({})).rejects.toMatchObject({ code: "AW_BAD_REQUEST" });
  });

  it("maps server ops error codes to stable client errors", async () => {
    const api = createUiApi("/api/anic-wiki", (url: string) => {
      if (url.includes("/proposal")) return json({ error: "proposal_not_found" }, 404);
      if (url.includes("/packs")) return json({ error: "pack_disabled" }, 400);
      return json({ error: "compile_unavailable" }, 503);
    });
    await expect(api.proposalDetail("p-missing")).rejects.toMatchObject({
      code: "AW_NOT_FOUND",
    });
    await expect(
      api.managePack({ action: "reimport", packId: "anic-wiki.starter" }),
    ).rejects.toMatchObject({ code: "AW_BAD_REQUEST" });
    await expect(api.compileOverview()).rejects.toMatchObject({
      code: "AW_STORE_UNAVAILABLE",
    });
  });

  it("fetches maintenance snapshot and posts whitelisted actions with guards", async () => {
    const maintenance = {
      mode: "git",
      capabilities: { rebuild: true, commit: true, sync: true, backup: true },
      audit: [],
      degraded: [],
    };
    const run = {
      ok: true,
      action: "backup",
      ts: "2026-12-22T08:00:00.000Z",
      durationMs: 8,
      detail: "已生成备份 backups/a.tar.gz",
      maintenance,
    };
    const fetcher = vi.fn((url: string, init?: RequestInit) => {
      if (init?.method === "POST") return json(run);
      return json(maintenance);
    });
    const api = createUiApi("/api/anic-wiki", fetcher);
    expect((await api.maintenance()).mode).toBe("git");
    expect(fetcher).toHaveBeenLastCalledWith(
      "/api/anic-wiki/maintenance",
      expect.objectContaining({ method: "GET", credentials: "same-origin" }),
    );
    const res = await api.runMaintenance("backup");
    expect(res.ok).toBe(true);
    const call = fetcher.mock.calls[1]!;
    expect(call[0]).toBe("/api/anic-wiki/maintenance");
    expect((call[1] as RequestInit).method).toBe("POST");
    expect((call[1] as RequestInit).headers).toMatchObject({
      [WRITE_REQUEST_HEADER]: WRITE_REQUEST_HEADER_VALUE,
      "Content-Type": "application/json",
    });
    expect(JSON.parse((call[1] as RequestInit).body as string)).toEqual({ action: "backup" });

    await expect(api.runMaintenance("restore" as never)).rejects.toMatchObject({
      code: "AW_BAD_REQUEST",
    });
    const mismatch = createUiApi("/api/anic-wiki", () => json({ not: "maintenance" }));
    await expect(mismatch.maintenance()).rejects.toMatchObject({ code: "AW_INTERNAL" });
  });

  it("maps maintenance unavailable and invalid action server errors", async () => {
    const unavailable = createUiApi("/api/anic-wiki", () =>
      json({ error: "maintenance_unavailable" }, 503),
    );
    await expect(unavailable.maintenance()).rejects.toMatchObject({
      code: "AW_STORE_UNAVAILABLE",
      fix: expect.stringContaining("存储运行期服务"),
    });
    const invalid = createUiApi("/api/anic-wiki", () =>
      json({ error: "invalid_maintenance_action" }, 400),
    );
    await expect(invalid.runMaintenance("backup")).rejects.toMatchObject({
      code: "AW_BAD_REQUEST",
    });
  });
});
