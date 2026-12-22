/**
 * Web 路由新增能力测试：知识库分页参数、/kb/document 参数校验、/kb/study 受控 POST 面、
 * 错误码映射、载荷上限与客户端断开时的 AbortSignal 透传。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { createUiHandler, type UiDataServices } from "../../src/host/web-routes";
import { ConsoleError } from "../../src/host/console-error";

let server: Server | undefined;

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
});

const DOC_ID = "aaaaaaaaaaaaaaaa";
const WRITE_HEADERS = {
  "content-type": "application/json",
  "x-anic-wiki-request": "1",
};

function baseServices(overrides: Record<string, unknown> = {}) {
  return {
    status: vi.fn(async () => ({}) as never),
    search: vi.fn(async () => ({ items: [] }) as never),
    recall: vi.fn(async () => ({ items: [] }) as never),
    proposals: vi.fn(async () => ({ items: [] }) as never),
    kb: vi.fn(async () => ({ kb: { id: "general" } }) as never),
    kbPage: vi.fn(async () => ({ kbId: "general", pageId: "p" }) as never),
    kbDocument: vi.fn(async () => ({ kbId: "general", docId: DOC_ID }) as never),
    kbStudy: vi.fn(async () => ({ content: "ok" }) as never),
    settings: vi.fn(async () => ({}) as never),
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

describe("web routes: KB pagination and document reader", () => {
  it("forwards independent page/docPage params and validates document route", async () => {
    const services = baseServices();
    const base = await start(services);
    const kb = await fetch(`${base}/api/anic-wiki/kb?kb=general&limit=5&page=2&docPage=3`);
    expect(kb.status).toBe(200);
    expect(services.kb).toHaveBeenCalledWith("general", 5, 2, 3);

    const doc = await fetch(
      `${base}/api/anic-wiki/kb/document?kb=general&docId=${DOC_ID}&page=2&limit=99`,
    );
    expect(doc.status).toBe(200);
    expect(services.kbDocument).toHaveBeenCalledWith("general", DOC_ID, 2, 10);

    const focus = await fetch(
      `${base}/api/anic-wiki/kb/document?kb=general&docId=${DOC_ID}&page=3&limit=3&chunkId=5`,
    );
    expect(focus.status).toBe(200);
    expect(services.kbDocument).toHaveBeenLastCalledWith("general", DOC_ID, 3, 3, 5);

    const emptyChunk = await fetch(
      `${base}/api/anic-wiki/kb/document?kb=general&docId=${DOC_ID}&chunkId=`,
    );
    expect(emptyChunk.status).toBe(200);
    expect(services.kbDocument).toHaveBeenLastCalledWith("general", DOC_ID, 1, 3);

    for (const bad of ["abc", "-1", "1.5", "9999999999", "5a"]) {
      const res = await fetch(
        `${base}/api/anic-wiki/kb/document?kb=general&docId=${DOC_ID}&chunkId=${bad}`,
      );
      expect(res.status, bad).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_chunk_id" });
    }

    const notFound = baseServices({
      kbDocument: vi.fn(async () => {
        throw new ConsoleError(404, "chunk_not_found");
      }),
    });
    const base3 = await start(notFound);
    const missingChunk = await fetch(
      `${base3}/api/anic-wiki/kb/document?kb=general&docId=${DOC_ID}&chunkId=99`,
    );
    expect(missingChunk.status).toBe(404);
    expect(await missingChunk.json()).toEqual({ error: "chunk_not_found" });

    const badDoc = await fetch(`${base}/api/anic-wiki/kb/document?kb=general&docId=bad`);
    expect(badDoc.status).toBe(400);
    expect(await badDoc.json()).toEqual({ error: "invalid_doc_id" });

    const unknownKb = await fetch(`${base}/api/anic-wiki/kb/document?kb=nope&docId=${DOC_ID}`);
    expect(unknownKb.status).toBe(400);
    expect(await unknownKb.json()).toEqual({ error: "unknown_kb" });

    const missingService = baseServices({ kbDocument: undefined, kb: undefined });
    const base2 = await start(missingService);
    const noDoc = await fetch(`${base2}/api/anic-wiki/kb/document?kb=general&docId=${DOC_ID}`);
    expect(noDoc.status).toBe(503);
    expect(await noDoc.json()).toEqual({ error: "unavailable" });
    const noKb = await fetch(`${base2}/api/anic-wiki/kb?kb=general`);
    expect(noKb.status).toBe(503);
  });

  it("guards POST /kb/study with method/header/body/error mapping", async () => {
    const services = baseServices();
    const base = await start(services);
    const body = JSON.stringify({
      targetType: "page",
      kbId: "general",
      pageId: "page-a",
      action: "summary",
    });

    const getDenied = await fetch(`${base}/api/anic-wiki/kb/study`);
    expect(getDenied.status).toBe(405);
    expect(getDenied.headers.get("allow")).toBe("POST");

    const headerDenied = await fetch(`${base}/api/anic-wiki/kb/study`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(headerDenied.status).toBe(403);
    expect(await headerDenied.json()).toEqual({ error: "forbidden_write" });

    const crossSite = await fetch(`${base}/api/anic-wiki/kb/study`, {
      method: "POST",
      headers: { ...WRITE_HEADERS, origin: "https://evil.example" },
      body,
    });
    expect(crossSite.status).toBe(403);
    expect(await crossSite.json()).toEqual({ error: "forbidden_origin" });

    const invalidJson = await fetch(`${base}/api/anic-wiki/kb/study`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: "{oops",
    });
    expect(invalidJson.status).toBe(400);

    const ok = await fetch(`${base}/api/anic-wiki/kb/study`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body,
    });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ content: "ok" });
    expect(services.kbStudy).toHaveBeenCalledWith(JSON.parse(body), expect.any(AbortSignal));

    const tooBig = await fetch(`${base}/api/anic-wiki/kb/study`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify({ pad: "x".repeat(20_000) }),
    });
    expect(tooBig.status).toBe(413);

    const missing = baseServices({ kbStudy: undefined });
    const base2 = await start(missing);
    const unavailable = await fetch(`${base2}/api/anic-wiki/kb/study`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body,
    });
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: "llm_unavailable" });
  });

  it("maps study errors and aborts in-flight host call when client disconnects", async () => {
    for (const [status, code, httpStatus] of [
      [503, "llm_unavailable", 503],
      [504, "llm_timeout", 504],
      [502, "llm_failed", 502],
    ] as const) {
      const services = baseServices({
        kbStudy: vi.fn(async () => {
          throw new ConsoleError(status, code);
        }),
      });
      const base = await start(services);
      const res = await fetch(`${base}/api/anic-wiki/kb/study`, {
        method: "POST",
        headers: WRITE_HEADERS,
        body: JSON.stringify({
          targetType: "page",
          kbId: "general",
          pageId: "page-a",
          action: "summary",
        }),
      });
      expect(res.status).toBe(httpStatus);
      expect(await res.json()).toEqual({ error: code });
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }

    let aborted = false;
    const services = baseServices({
      kbStudy: vi.fn(
        (_body: unknown, signal?: AbortSignal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener(
              "abort",
              () => {
                aborted = true;
                reject(new ConsoleError(503, "llm_unavailable", "llm_aborted"));
              },
              { once: true },
            );
          }),
      ),
    });
    const base = await start(services);
    const controller = new AbortController();
    const pending = fetch(`${base}/api/anic-wiki/kb/study`, {
      method: "POST",
      headers: WRITE_HEADERS,
      body: JSON.stringify({
        targetType: "document",
        kbId: "general",
        docId: DOC_ID,
        action: "quiz",
      }),
      signal: controller.signal,
    }).catch(() => undefined);
    await vi.waitFor(() => expect(services.kbStudy).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort();
    await pending;
    await vi.waitFor(() => expect(aborted).toBe(true));
  });
});
