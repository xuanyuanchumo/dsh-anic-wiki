/**
 * 知识库只读页面详情测试：ConsoleService 白名单投影/裁剪/归属隔离、/kb/page 路由与守卫。
 */
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { normalizeConfig } from "../../src/config-normalize";
import { GovernanceEngine } from "../../src/engines/governance";
import { ConsoleError, createConsoleService } from "../../src/host/console-service";
import { createUiHandler, type UiDataServices } from "../../src/host/web-routes";
import { buildKnowledgeBaseDescriptors } from "../../src/shared/knowledge-bases";
import { buildUiUrl, isKnowledgeBasePageDetailDto } from "../../src/shared/ui-api";
import type { KnowledgeBasePageDetailDto, StatusDto } from "../../src/shared/dto";

const NOW = new Date("2026-12-20T12:00:00.000Z");
const PAGE = {
  pageId: "budget-page",
  kbId: "general",
  type: "concept",
  title: "召回预算",
  summary: "预算摘要",
  tags: ["预算", "召回"],
  aliases: ["budget"],
  updated: "2026-12-20T08:00:00.000Z",
  sources: ["aaaaaaaaaaaaaaaa#0@0123456789abcdef"],
  body: "第一行\r\n\t第二行\u0007结束",
  sourcePath: "/secret/path/budget.md",
};

function detailBody(
  overrides: Partial<KnowledgeBasePageDetailDto> = {},
): KnowledgeBasePageDetailDto {
  return {
    kbId: "general",
    pageId: PAGE.pageId,
    title: PAGE.title,
    type: "concept",
    summary: PAGE.summary,
    tags: PAGE.tags,
    aliases: PAGE.aliases,
    updated: PAGE.updated,
    sources: PAGE.sources,
    body: PAGE.body,
    bodyTruncated: false,
    degraded: ["host:jobs"],
    ...overrides,
  };
}

async function expectConsoleError(fn: () => Promise<unknown>, code: string): Promise<ConsoleError> {
  try {
    await fn();
  } catch (err) {
    expect(err).toBeInstanceOf(ConsoleError);
    expect((err as ConsoleError).code).toBe(code);
    return err as ConsoleError;
  }
  throw new Error(`expected ConsoleError ${code}`);
}

function makeService(
  overrides: { withGetPage?: boolean; page?: unknown; throwOnGet?: boolean } = {},
) {
  const { cfg } = normalizeConfig({});
  const wiki = {
    kind: "fs",
    listPages: vi.fn(async () => [PAGE]),
    ...(overrides.withGetPage === false
      ? {}
      : {
          getPage: vi.fn(async () => {
            if (overrides.throwOnGet) throw new Error("store broken");
            return overrides.page === undefined ? PAGE : overrides.page;
          }),
        }),
  };
  const service = createConsoleService({
    ctx: { get: () => undefined },
    get config() {
      return cfg;
    },
    descriptors: () => buildKnowledgeBaseDescriptors(cfg.knowledgeBases.custom),
    index: { listDocuments: async () => [] },
    wiki,
    governance: new GovernanceEngine(() => NOW),
    now: () => NOW,
    degraded: () => ["host:jobs", "host:jobs"],
  });
  return { service, wiki };
}

describe("ConsoleService knowledge base page detail", () => {
  it("projects page fields read-only, normalizes body and never leaks sourcePath", async () => {
    const { service } = makeService();
    const dto = await service.getKnowledgeBasePageDetail("general", "budget-page");
    expect(dto).toEqual({
      kbId: "general",
      pageId: "budget-page",
      title: "召回预算",
      type: "concept",
      summary: "预算摘要",
      tags: ["预算", "召回"],
      aliases: ["budget"],
      updated: "2026-12-20T08:00:00.000Z",
      sources: ["aaaaaaaaaaaaaaaa#0@0123456789abcdef"],
      body: "第一行\n\t第二行 结束",
      bodyTruncated: false,
      degraded: ["host:jobs"],
      backlinks: [],
      quality: {
        score: 45,
        grade: "D",
        weak: ["completeness", "connectivity"],
        dimensions: [
          { key: "completeness", score: 10, max: 40 },
          { key: "traceability", score: 15, max: 25 },
          { key: "freshness", score: 20, max: 20 },
          { key: "connectivity", score: 0, max: 15 },
        ],
        hints: [
          {
            dimension: "completeness",
            code: "missing_sections",
            text: "补充章节：Key Facts、Related Pages、Related Sources",
          },
          {
            dimension: "traceability",
            code: "single_trace",
            text: "再补充 1 条可追溯来源以获得完整可追溯分",
          },
          {
            dimension: "connectivity",
            code: "no_outlinks",
            text: "在正文添加 [[pageId]] 链接到相关页面",
          },
          {
            dimension: "connectivity",
            code: "no_inlinks",
            text: "让相关页面通过 [[pageId]] 引用本页，提升可发现性",
          },
        ],
      },
    });
    const json = JSON.stringify(dto);
    expect(json).not.toContain("/secret/");
    expect(json).not.toContain("sourcePath");
    expect(isKnowledgeBasePageDetailDto(dto)).toBe(true);
  });

  it("truncates long bodies and clips metadata list lengths", async () => {
    const longPage = {
      ...PAGE,
      body: "字".repeat(20_500),
      tags: Array.from({ length: 60 }, (_, i) => `tag-${i}`),
      aliases: Array.from({ length: 60 }, (_, i) => `alias-${i}`),
      sources: Array.from({ length: 60 }, (_, i) => `s-${i}`.repeat(120)),
    };
    const { service } = makeService({ page: longPage });
    const dto = await service.getKnowledgeBasePageDetail("general", "budget-page");
    expect(dto.bodyTruncated).toBe(true);
    expect(dto.body).toBe("字".repeat(20_000));
    expect(dto.tags).toHaveLength(50);
    expect(dto.aliases).toHaveLength(50);
    expect(dto.sources).toHaveLength(50);
    expect(dto.sources[0]).toHaveLength(200);
    expect(isKnowledgeBasePageDetailDto(dto)).toBe(true);
  });

  it("clips by Unicode code points without splitting surrogate pairs", async () => {
    const { service } = makeService({
      page: {
        ...PAGE,
        title: "😀".repeat(210),
        summary: "😀".repeat(310),
        body: "😀".repeat(20_005),
      },
    });
    const dto = await service.getKnowledgeBasePageDetail("general", "budget-page");
    expect(Array.from(dto.title)).toHaveLength(200);
    expect(Array.from(dto.summary)).toHaveLength(300);
    expect(dto.bodyTruncated).toBe(true);
    expect(Array.from(dto.body)).toHaveLength(20_000);
    for (const field of [dto.title, dto.summary, dto.body]) {
      expect(/[\uD800-\uDFFF]/.test(field.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ""))).toBe(
        false,
      );
    }
  });

  it("projects applicability and lifecycle metadata read-only with whitelist clipping", async () => {
    const governed = {
      ...PAGE,
      appliesTo: {
        language: "java",
        versionRange: ">=17 <21",
        environment: "node",
        secret: "drop-me",
      },
      validFrom: "2026-01-01T00:00:00.000Z",
      validUntil: "2027-01-01T00:00:00.000Z",
      supersededBy: "new-budget-page",
    };
    const { service } = makeService({ page: governed });
    const dto = await service.getKnowledgeBasePageDetail("general", "budget-page");
    expect(dto.appliesTo).toEqual({
      language: "java",
      versionRange: ">=17 <21",
      environment: "node",
    });
    expect(dto.validFrom).toBe("2026-01-01T00:00:00.000Z");
    expect(dto.validUntil).toBe("2027-01-01T00:00:00.000Z");
    expect(dto.supersededBy).toBe("new-budget-page");
    expect(JSON.stringify(dto)).not.toContain("drop-me");
    const invalid = makeService({ page: { ...PAGE, appliesTo: ["bad"], validFrom: 123 } });
    const invalidDto = await invalid.service.getKnowledgeBasePageDetail("general", "budget-page");
    expect(invalidDto.appliesTo).toBeUndefined();
    expect(invalidDto.validFrom).toBeUndefined();
  });

  it("rejects unknown KB, invalid pageId, missing and cross-KB pages, and maps store errors", async () => {
    const { service } = makeService();
    await expectConsoleError(
      () => service.getKnowledgeBasePageDetail("nope", "budget-page"),
      "unknown_kb",
    );
    for (const bad of ["", "Bad ID!", "../secret", "a".repeat(65), "bad id"]) {
      await expectConsoleError(
        () => service.getKnowledgeBasePageDetail("general", bad),
        "invalid_page_id",
      );
    }
    await expectConsoleError(
      () => service.getKnowledgeBasePageDetail("experience", "budget-page"),
      "page_not_found",
    );
    const missing = makeService({ page: undefined, withGetPage: true });
    (missing.wiki.getPage as ReturnType<typeof vi.fn>).mockResolvedValueOnce(undefined);
    await expectConsoleError(
      () => missing.service.getKnowledgeBasePageDetail("general", "ghost"),
      "page_not_found",
    );
    const broken = makeService({ throwOnGet: true });
    const err = await expectConsoleError(
      () => broken.service.getKnowledgeBasePageDetail("general", "budget-page"),
      "unavailable",
    );
    expect(err.status).toBe(503);
  });

  it("falls back to listPages when wiki.getPage is unavailable", async () => {
    const { service } = makeService({ withGetPage: false });
    const dto = await service.getKnowledgeBasePageDetail("general", "budget-page");
    expect(dto.pageId).toBe("budget-page");
    await expectConsoleError(
      () => service.getKnowledgeBasePageDetail("general", "ghost"),
      "page_not_found",
    );
  });
});

let server: Server | undefined;
afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve) => server!.close(() => resolve()));
    server = undefined;
  }
});

async function start(services: Record<string, unknown>): Promise<string> {
  const handler = createUiHandler(
    services as unknown as UiDataServices,
    () => true,
    "/api/anic-wiki",
  );
  server = createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

function baseServices(overrides: Record<string, unknown> = {}) {
  return {
    status: vi.fn(async () => ({ ok: "status" }) as never),
    search: vi.fn(async () => ({ items: [] }) as never),
    recall: vi.fn(async () => ({ items: [] }) as never),
    proposals: vi.fn(async () => ({ items: [] }) as never),
    kb: vi.fn(async () => ({ kb: { id: "general" } }) as never),
    kbPage: vi.fn(async () => detailBody()),
    settings: vi.fn(async () => ({ editable: true }) as never),
    ...overrides,
  };
}

describe("GET /kb/page route", () => {
  it("serves read-only page detail with kb/pageId validation", async () => {
    const services = baseServices();
    const base = await start(services);
    const res = await fetch(`${base}/api/anic-wiki/kb/page?kb=general&pageId=budget-page`);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(services.kbPage).toHaveBeenCalledWith("general", "budget-page");
    expect(await res.json()).toMatchObject({ kbId: "general", pageId: "budget-page" });

    const head = await fetch(`${base}/api/anic-wiki/kb/page?kb=general&pageId=budget-page`, {
      method: "HEAD",
    });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");

    const unknown = await fetch(`${base}/api/anic-wiki/kb/page?kb=nope&pageId=budget-page`);
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: "unknown_kb" });

    const badId = await fetch(`${base}/api/anic-wiki/kb/page?kb=general&pageId=Bad`);
    expect(badId.status).toBe(400);
    expect(await badId.json()).toEqual({ error: "invalid_page_id" });
  });

  it("returns 503 when service missing and preserves known 400/404 errors only", async () => {
    const missing = await start(baseServices({ kbPage: undefined }));
    const unavailable = await fetch(`${missing}/api/anic-wiki/kb/page?kb=general&pageId=p1`);
    expect(unavailable.status).toBe(503);
    expect(await unavailable.json()).toEqual({ error: "unavailable" });

    const notFound = await start(
      baseServices({
        kbPage: vi.fn(async () => {
          throw new ConsoleError(404, "page_not_found");
        }),
      }),
    );
    const res404 = await fetch(`${notFound}/api/anic-wiki/kb/page?kb=general&pageId=p1`);
    expect(res404.status).toBe(404);
    expect(await res404.json()).toEqual({ error: "page_not_found" });

    const hidden = await start(
      baseServices({
        kbPage: vi.fn(async () => {
          throw new ConsoleError(400, "sb_internal");
        }),
      }),
    );
    const res400 = await fetch(`${hidden}/api/anic-wiki/kb/page?kb=general&pageId=p1`);
    expect(res400.status).toBe(400);
    expect(await res400.json()).toEqual({ error: "bad_request" });
  });
});

describe("UI API helpers and page detail guard", () => {
  it("builds nested /kb/page URL and rejects malformed page detail payloads", () => {
    expect(buildUiUrl("/api/anic-wiki", "kbPage", { kb: "general", pageId: "budget-page" })).toBe(
      "/api/anic-wiki/kb/page?kb=general&pageId=budget-page",
    );
    expect(buildUiUrl("/api/anic-wiki", "kb", { kb: "general", limit: 20 })).toBe(
      "/api/anic-wiki/kb?kb=general&limit=20",
    );
    expect(isKnowledgeBasePageDetailDto(detailBody())).toBe(true);
    expect(isKnowledgeBasePageDetailDto({ ...detailBody(), kbId: undefined })).toBe(false);
    expect(isKnowledgeBasePageDetailDto({ ...detailBody(), type: "nonsense" })).toBe(false);
    expect(isKnowledgeBasePageDetailDto({ ...detailBody(), tags: [1] })).toBe(false);
    expect(isKnowledgeBasePageDetailDto({ ...detailBody(), bodyTruncated: "no" })).toBe(false);
    expect(isKnowledgeBasePageDetailDto({ ...detailBody(), degraded: null })).toBe(false);
    expect(
      isKnowledgeBasePageDetailDto({
        ...detailBody(),
        status: { version: "0.2.3", ui: { enabled: true, reason: "" } } as unknown as StatusDto,
      }),
    ).toBe(true);
  });
});
