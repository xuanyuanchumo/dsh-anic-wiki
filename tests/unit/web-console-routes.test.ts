/**
 * Web UI 路由单测：知识库/设置读取、受控写入（同源头、JSON、上限、方法、错误映射）。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createUiHandler, type UiDataServices } from "../../src/host/web-routes";

let server: Server | undefined;

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
});

function baseServices(overrides: Record<string, unknown> = {}) {
  return {
    status: vi.fn(async () => ({ ok: "status" }) as never),
    search: vi.fn(async () => ({ items: [] }) as never),
    recall: vi.fn(async () => ({ items: [] }) as never),
    proposals: vi.fn(async () => ({ items: [] }) as never),
    kb: vi.fn(async () => ({ kb: { id: "general" } }) as never),
    health: vi.fn(
      async (kbId?: string) =>
        ({
          kb: kbId ?? "all",
          generatedAt: "2026-12-20T00:00:00.000Z",
          summary: { conflicts: 0, missingApplicability: 0, stale: 0 },
          conflictCandidates: [],
          missingApplicability: [],
          staleCandidates: [],
          baselineDrift: null,
          degraded: [],
        }) as never,
    ),
    settings: vi.fn(async () => ({ editable: true, settingsReason: "ok" }) as never),
    updateConfig: vi.fn(async () => ({ editable: true, settingsReason: "ok" }) as never),
    switchModel: vi.fn(
      async () =>
        ({
          current: { provider: "p", model: "m" },
          source: "plugin",
          hostCurrent: { provider: "p", model: "m" },
          config: { mode: "custom", provider: "p", model: "m" },
        }) as never,
    ),
    feedback: vi.fn(async () => ({
      recorded: true,
      kind: "wrong",
      targetId: "t",
      noteHash: "h",
      createdAt: "now",
    })),
    listFeedback: vi.fn(async () => ({ items: [] }) as never),
    ...overrides,
  };
}

async function start(services: unknown, prefix = "/api/anic-wiki"): Promise<string> {
  const handler = createUiHandler(services as UiDataServices, () => true, prefix);
  server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
  const port = (server!.address() as AddressInfo).port;
  return `http://127.0.0.1:${port}`;
}

const WRITE_HEADERS = {
  "content-type": "application/json",
  "x-anic-wiki-request": "1",
};

describe("web console routes: reads", () => {
  it("serves kb detail with normalized kb and clamped limit", async () => {
    const services = baseServices();
    const base = await start(services);
    const res = await fetch(`${base}/api/anic-wiki/kb?kb=general&limit=999`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(services.kb).toHaveBeenCalledWith("general", 50, 1, 1);

    const unknown = await fetch(`${base}/api/anic-wiki/kb?kb=nope`);
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: "unknown_kb" });

    const missing = await fetch(`${base}/api/anic-wiki/kb`);
    expect(missing.status).toBe(400);
  });

  it("serves settings snapshot, feedback history and rejects GET on POST-only write routes", async () => {
    const services = baseServices();
    const base = await start(services);
    const res = await fetch(`${base}/api/anic-wiki/settings`);
    expect(res.status).toBe(200);
    expect(services.settings).toHaveBeenCalledTimes(1);

    const history = await fetch(`${base}/api/anic-wiki/feedback?limit=999`);
    expect(history.status).toBe(200);
    expect(history.headers.get("cache-control")).toBe("no-store");
    expect(services.listFeedback).toHaveBeenCalledWith(50);
    expect(await history.json()).toEqual({ items: [] });

    for (const route of ["config", "model"]) {
      const denied = await fetch(`${base}/api/anic-wiki/${route}`);
      expect(denied.status).toBe(405);
      expect(denied.headers.get("allow")).toBe("POST");
      expect(await denied.json()).toEqual({ error: "method_not_allowed" });
    }

    const deleteDenied = await fetch(`${base}/api/anic-wiki/feedback`, { method: "DELETE" });
    expect(deleteDenied.status).toBe(405);
    expect(deleteDenied.headers.get("allow")).toBe("GET, HEAD, POST");
    const putDenied = await fetch(`${base}/api/anic-wiki/feedback`, { method: "PUT" });
    expect(putDenied.status).toBe(405);
    expect(putDenied.headers.get("allow")).toBe("GET, HEAD, POST");
  });

  it("forwards search sourceType filter and rejects unknown source types", async () => {
    const services = baseServices();
    const base = await start(services);
    const filtered = await fetch(
      `${base}/api/anic-wiki/search?q=budget&sourceType=web&kb=general&limit=3`,
    );
    expect(filtered.status).toBe(200);
    expect(services.search).toHaveBeenCalledWith("budget", 3, "general", "web");

    const all = await fetch(`${base}/api/anic-wiki/search?q=budget&sourceType=ALL`);
    expect(all.status).toBe(200);
    expect(services.search).toHaveBeenLastCalledWith("budget", 5, undefined, undefined);

    const bad = await fetch(`${base}/api/anic-wiki/search?q=budget&sourceType=other`);
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "invalid_source_type" });
    expect(services.search).toHaveBeenCalledTimes(2);
  });

  it("serves health overview with kb scoping, rejects unknown kb and non-GET", async () => {
    const services = baseServices();
    const base = await start(services);
    const all = await fetch(`${base}/api/anic-wiki/health`);
    expect(all.status).toBe(200);
    expect(all.headers.get("cache-control")).toBe("no-store");
    expect(services.health).toHaveBeenLastCalledWith(undefined);
    expect((await all.json()).kb).toBe("all");

    const general = await fetch(`${base}/api/anic-wiki/health?kb=general`);
    expect(general.status).toBe(200);
    expect(services.health).toHaveBeenLastCalledWith("general");
    expect((await general.json()).kb).toBe("general");

    const allAlias = await fetch(`${base}/api/anic-wiki/health?kb=all`);
    expect(allAlias.status).toBe(200);
    expect(services.health).toHaveBeenLastCalledWith(undefined);

    const unknown = await fetch(`${base}/api/anic-wiki/health?kb=ghost`);
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: "unknown_kb" });
    expect(services.health).toHaveBeenCalledTimes(3);

    const post = await fetch(`${base}/api/anic-wiki/health`, { method: "POST" });
    expect(post.status).toBe(405);
    expect(post.headers.get("allow")).toBe("GET, HEAD");
  });

  it("returns 503 when optional read services are missing", async () => {
    const base = await start(
      baseServices({
        kb: undefined,
        health: undefined,
        settings: undefined,
        listFeedback: undefined,
      }),
    );
    expect((await fetch(`${base}/api/anic-wiki/kb?kb=general`)).status).toBe(503);
    const health = await fetch(`${base}/api/anic-wiki/health`);
    expect(health.status).toBe(503);
    expect(await health.json()).toEqual({ error: "health_unavailable" });
    expect((await fetch(`${base}/api/anic-wiki/settings`)).status).toBe(503);
    const feedback = await fetch(`${base}/api/anic-wiki/feedback`);
    expect(feedback.status).toBe(503);
    expect(await feedback.json()).toEqual({ error: "feedback_unavailable" });
  });

  it("passes through whitelisted 403/409 codes on reads and hides unexpected failures", async () => {
    const services = baseServices({
      health: vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error("denied"), { code: "forbidden" }))
        .mockRejectedValueOnce(Object.assign(new Error("conflict"), { code: "settings_conflict" }))
        .mockRejectedValueOnce(new Error("boom")),
    });
    const base = await start(services);
    const forbidden = await fetch(`${base}/api/anic-wiki/health`);
    expect(forbidden.status).toBe(403);
    expect(await forbidden.json()).toEqual({ error: "forbidden" });
    const conflict = await fetch(`${base}/api/anic-wiki/health`);
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "settings_conflict" });
    const boom = await fetch(`${base}/api/anic-wiki/health`);
    expect(boom.status).toBe(503);
    expect(await boom.json()).toEqual({ error: "unavailable" });
  });
});

describe("web console routes: write guards", () => {
  it("requires custom write header, JSON content type and non-cross-site origin", async () => {
    const services = baseServices();
    const base = await start(services);
    const url = `${base}/api/anic-wiki/config`;

    const noHeader = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedRevision: 1, patch: { recall: { topK: 2 } } }),
    });
    expect(noHeader.status).toBe(403);
    expect(await noHeader.json()).toEqual({ error: "forbidden_write" });

    const badType = await fetch(url, {
      method: "POST",
      headers: { ...WRITE_HEADERS, "content-type": "text/plain" },
      body: "{}",
    });
    expect(badType.status).toBe(415);

    const badJson = await fetch(url, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: "{not-json",
    });
    expect(badJson.status).toBe(400);
    expect(await badJson.json()).toEqual({ error: "invalid_json" });

    const crossSite = await fetch(url, {
      method: "POST",
      headers: { ...WRITE_HEADERS, origin: "https://evil.example" },
      body: JSON.stringify({ expectedRevision: 1, patch: {} }),
    });
    expect(crossSite.status).toBe(403);
    expect(await crossSite.json()).toEqual({ error: "forbidden_origin" });

    const tooBig = await fetch(url, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify({ expectedRevision: 1, patch: { x: "a".repeat(17 * 1024) } }),
    });
    expect(tooBig.status).toBe(413);
    expect(await tooBig.json()).toEqual({ error: "payload_too_large" });
    expect(services.updateConfig).not.toHaveBeenCalled();
  });

  it("forwards config, model and feedback writes and maps service errors", async () => {
    const services = baseServices();
    const base = await start(services);
    const configBody = { expectedRevision: 2, patch: { recall: { enabled: false } } };
    const configRes = await fetch(`${base}/api/anic-wiki/config`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify(configBody),
    });
    expect(configRes.status).toBe(200);
    expect(services.updateConfig).toHaveBeenCalledWith(configBody);

    const modelBody = {
      mode: "custom",
      provider: "p",
      model: "m",
      reasoningEffort: "high",
    };
    const modelRes = await fetch(`${base}/api/anic-wiki/model`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify(modelBody),
    });
    expect(modelRes.status).toBe(200);
    expect(await modelRes.json()).toEqual({
      current: { provider: "p", model: "m" },
      source: "plugin",
      hostCurrent: { provider: "p", model: "m" },
      config: { mode: "custom", provider: "p", model: "m" },
    });
    expect(services.switchModel).toHaveBeenCalledWith(modelBody);

    const inheritBody = { mode: "inherit" };
    const inheritRes = await fetch(`${base}/api/anic-wiki/model`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify(inheritBody),
    });
    expect(inheritRes.status).toBe(200);
    expect(services.switchModel).toHaveBeenCalledWith(inheritBody);

    const fbBody = { kind: "wrong", targetId: "trace-1" };
    const fbRes = await fetch(`${base}/api/anic-wiki/feedback`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify(fbBody),
    });
    expect(fbRes.status).toBe(200);
    expect(services.feedback).toHaveBeenCalledWith(fbBody);

    (services.updateConfig as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      Object.assign(new Error("conflict"), { code: "settings_conflict", status: 409 }),
    );
    const conflict = await fetch(`${base}/api/anic-wiki/config`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify(configBody),
    });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: "settings_conflict" });

    (services.updateConfig as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      Object.assign(new Error("in use"), { code: "kb_in_use", status: 400 }),
    );
    const inUse = await fetch(`${base}/api/anic-wiki/config`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify(configBody),
    });
    expect(inUse.status).toBe(400);
    expect(await inUse.json()).toEqual({ error: "kb_in_use" });

    (services.updateConfig as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      Object.assign(new Error("readonly"), { code: "settings_readonly", status: 403 }),
    );
    const readonly = await fetch(`${base}/api/anic-wiki/config`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify(configBody),
    });
    expect(readonly.status).toBe(403);
    expect(await readonly.json()).toEqual({ error: "settings_readonly" });

    (services.updateConfig as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      Object.assign(new Error("missing namespace"), {
        code: "settings_unavailable",
        status: 503,
      }),
    );
    const unavailableConfig = await fetch(`${base}/api/anic-wiki/config`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify(configBody),
    });
    expect(unavailableConfig.status).toBe(503);
    expect(await unavailableConfig.json()).toEqual({ error: "settings_unavailable" });

    (services.switchModel as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      Object.assign(new Error("unavailable"), { code: "model_switch_unavailable", status: 503 }),
    );
    const unavailable = await fetch(`${base}/api/anic-wiki/model`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify(modelBody),
    });
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: "model_switch_unavailable" });

    (services.feedback as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("unexpected boom"),
    );
    const unexpected = await fetch(`${base}/api/anic-wiki/feedback`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify(fbBody),
    });
    expect(unexpected.status).toBe(503);
    expect(await unexpected.json()).toEqual({ error: "unavailable" });
  });

  it("rejects an empty write body and reports missing write services as 503", async () => {
    const services = baseServices({
      updateConfig: undefined,
      switchModel: undefined,
      feedback: undefined,
    });
    const base = await start(services);
    const empty = await fetch(`${base}/api/anic-wiki/config`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: "",
    });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ error: "empty_body" });

    for (const [route, expected] of [
      ["config", "settings_unavailable"],
      ["model", "model_switch_unavailable"],
      ["feedback", "feedback_unavailable"],
    ] as const) {
      const res = await fetch(`${base}/api/anic-wiki/${route}`, {
        method: "POST",
        headers: WRITE_HEADERS,
        body: JSON.stringify({ ok: true }),
      });
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: expected });
    }
  });
});
