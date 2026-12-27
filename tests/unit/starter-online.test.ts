/**
 * starter 联网版本比对单测（FR-76）：URL 安全边界、probe 校验、canonical 解析、有界抓取、
 * 状态判定（current/stale/moved/version_advanced/unreachable/invalid_probe）与汇总门禁。
 */
import { describe, expect, it } from "vite-plus/test";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  checkSourceOnline,
  checkStarterOnline,
  fetchBounded,
  parsePublicHttpsUrl,
  resolveCanonicalTarget,
  safeUrlLabel,
  validateOnlineProbe,
} from "../../scripts/check-starter-online.mjs";

interface FakeRoute {
  status?: number;
  body?: string;
  headers?: Record<string, string>;
}

function mockFetch(routes: Record<string, FakeRoute | (() => never)>) {
  const calls: string[] = [];
  const fn = async (input: string) => {
    calls.push(input);
    const route = routes[input];
    if (!route) throw new Error(`unexpected url ${input}`);
    if (typeof route === "function") return route();
    return new Response(route.body ?? "", {
      status: route.status ?? 200,
      headers: route.headers ?? {},
    });
  };
  return { fn, calls };
}

describe("starter online check helpers", () => {
  it("accepts only public https urls and strips query/hash in labels", () => {
    expect(parsePublicHttpsUrl("https://docs.oracle.com/en/java/javase/")?.hostname).toBe(
      "docs.oracle.com",
    );
    for (const bad of [
      "http://docs.oracle.com/",
      "https://localhost/x",
      "https://127.0.0.1/x",
      "https://[::1]/x",
      "https://user:pass@example.com/",
      "https://a.local/x",
      "not a url",
      "",
    ]) {
      expect(parsePublicHttpsUrl(bad), bad).toBeNull();
    }
    expect(safeUrlLabel("https://example.com/a/b?token=secret#frag")).toBe(
      "https://example.com/a/b",
    );
    expect(safeUrlLabel("http://example.com")).toBe("invalid-url");
  });

  it("validates onlineProbe shapes and keeps the shipped sources.json valid", () => {
    expect(validateOnlineProbe(undefined)).toEqual([]);
    expect(validateOnlineProbe({ expect: ["ToolDefinition"] })).toEqual([]);
    expect(
      validateOnlineProbe({
        url: "https://docs.oracle.com/en/java/javase/",
        latestPattern: "javase/(\\d+)/",
        baselineRef: "21",
      }),
    ).toEqual([]);
    expect(validateOnlineProbe({ expect: [] }).length).toBeGreaterThan(0);
    expect(validateOnlineProbe({ expect: ["x"], extra: 1 }).join()).toContain("未知字段");
    expect(
      validateOnlineProbe({ latestPattern: "javase/\\d+/", baselineRef: "21" }).join(),
    ).toContain("捕获组");
    expect(
      validateOnlineProbe({ latestPattern: "v(\\d+)", baselineRef: "x" }).length,
    ).toBeGreaterThan(0);
    expect(
      validateOnlineProbe({ expect: ["x"], url: "http://example.com" }).length,
    ).toBeGreaterThan(0);
    const shipped = JSON.parse(
      readFileSync(path.join(process.cwd(), "packs/starter/sources.json"), "utf8"),
    ) as { sources: Array<{ onlineProbe?: unknown }> };
    for (const source of shipped.sources) {
      expect(validateOnlineProbe(source.onlineProbe), JSON.stringify(source.onlineProbe)).toEqual(
        [],
      );
      expect(source.onlineProbe).toBeDefined();
    }
  });

  it("resolves canonical, meta-refresh and location.replace targets", () => {
    const base = "https://dev.java/learn/oop/";
    expect(
      resolveCanonicalTarget(
        '<link rel="canonical" href="/learn/language/oop/classes/">',
        base,
      )?.toString(),
    ).toBe("https://dev.java/learn/language/oop/classes/");
    expect(
      resolveCanonicalTarget(
        '<noscript><meta http-equiv="refresh" content="0;url=/learn/api/x/"></noscript>',
        base,
      )?.pathname,
    ).toBe("/learn/api/x/");
    expect(
      resolveCanonicalTarget('window.location.replace("/learn/y/" + qs)', base)?.pathname,
    ).toBe("/learn/y/");
    expect(resolveCanonicalTarget("<html>plain</html>", base)).toBeNull();
    expect(
      resolveCanonicalTarget('<link rel="canonical" href="http://insecure/">', base),
    ).toBeNull();
  });

  it("follows bounded redirects, blocks unsafe hops, and caps time/size", async () => {
    const ok = mockFetch({
      "https://a.example/start": { status: 302, headers: { location: "/next" } },
      "https://a.example/next": { body: "hello", headers: { "content-length": "5" } },
    });
    const res = await fetchBounded("https://a.example/start", { fetchImpl: ok.fn });
    expect(res).toMatchObject({ ok: true, status: 200, text: "hello", bytes: 5 });
    expect(ok.calls).toEqual(["https://a.example/start", "https://a.example/next"]);

    const blocked = mockFetch({
      "https://a.example/start": { status: 301, headers: { location: "http://a.example/x" } },
    });
    expect(await fetchBounded("https://a.example/start", { fetchImpl: blocked.fn })).toMatchObject({
      ok: false,
      error: "blocked_redirect",
    });
    const loop = mockFetch({
      "https://a.example/1": { status: 302, headers: { location: "https://a.example/2" } },
      "https://a.example/2": { status: 302, headers: { location: "https://a.example/1" } },
    });
    expect(
      await fetchBounded("https://a.example/1", { fetchImpl: loop.fn, maxRedirects: 2 }),
    ).toMatchObject({ ok: false, error: "too_many_redirects" });

    const big = mockFetch({ "https://a.example/big": { body: "x".repeat(64) } });
    expect(
      await fetchBounded("https://a.example/big", { fetchImpl: big.fn, maxBytes: 16 }),
    ).toMatchObject({ ok: false, error: "too_large" });

    const slow = mockFetch({
      "https://a.example/slow": () => {
        throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      },
    });
    expect(await fetchBounded("https://a.example/slow", { fetchImpl: slow.fn })).toMatchObject({
      ok: false,
      error: "timeout",
    });
    expect(await fetchBounded("http://a.example/x", { fetchImpl: ok.fn })).toMatchObject({
      ok: false,
      error: "invalid_url",
    });
  });
});

describe("starter online check verdicts", () => {
  const url = "https://docs.example.com/guide/";
  const source = (onlineProbe: unknown) => ({ path: "docs/a.md", sourceUrl: url, onlineProbe });

  it("classifies current, stale, version_advanced, unreachable and invalid_probe", async () => {
    const page = mockFetch({
      [url]: { body: "<h1>Guide v2</h1><a href='javase/21/'>21</a><a href='javase/27/'>27</a>" },
    });
    expect(
      await checkSourceOnline(source({ expect: ["Guide v2"] }), { fetchImpl: page.fn }),
    ).toMatchObject({ status: "current", severity: "ok", httpStatus: 200 });
    expect(
      await checkSourceOnline(source({ expect: ["Guide v3"] }), { fetchImpl: page.fn }),
    ).toMatchObject({ status: "stale", severity: "fail", missing: ["Guide v3"] });
    expect(
      await checkSourceOnline(
        source({ latestPattern: "javase/(\\d+)/", baselineRef: "21", versionLabel: "Java SE" }),
        { fetchImpl: page.fn },
      ),
    ).toMatchObject({
      status: "version_advanced",
      severity: "review",
      observedVersion: 27,
      baselineRef: 21,
      versionLabel: "Java SE",
    });
    const offline = mockFetch({
      [url]: () => {
        throw new Error("ENOTFOUND");
      },
    });
    expect(
      await checkSourceOnline(source({ expect: ["x"] }), { fetchImpl: offline.fn }),
    ).toMatchObject({ status: "unreachable", severity: "review", error: "network" });
    expect(await checkSourceOnline(source({ expect: [] }), { fetchImpl: page.fn })).toMatchObject({
      status: "invalid_probe",
      severity: "fail",
    });
  });

  it("detects canonical moves, follows the target for snippet checks, and labels safely", async () => {
    const moved = mockFetch({
      [url]: {
        body: '<link rel="canonical" href="/guide/v2/classes/"><p>moved</p>',
      },
      "https://docs.example.com/guide/v2/classes/": { body: "<h1>Classes and Objects</h1>" },
    });
    const verdict = await checkSourceOnline(source({ expect: ["Classes and Objects"] }), {
      fetchImpl: moved.fn,
    });
    expect(verdict).toMatchObject({
      status: "moved",
      severity: "fail",
      movedTo: "https://docs.example.com/guide/v2/classes/",
      path: "docs/a.md",
      sourceUrl: "https://docs.example.com/guide/",
    });
    expect(moved.calls).toHaveLength(2);
    const movedStale = mockFetch({
      [url]: { body: '<link rel="canonical" href="/guide/v2/classes/">' },
      "https://docs.example.com/guide/v2/classes/": { body: "gone content" },
    });
    expect(
      await checkSourceOnline(source({ expect: ["Classes and Objects"] }), {
        fetchImpl: movedStale.fn,
      }),
    ).toMatchObject({ status: "stale", severity: "fail" });
  });

  it("aggregates summaries, filters sources, and applies strict mode to reviews", async () => {
    const routes = {
      "https://docs.example.com/current": { body: "ok page" },
      "https://docs.example.com/newer": { body: "ver 30 docs" },
      "https://docs.example.com/gone": { status: 404, body: "" },
    };
    const fetchImpl = mockFetch(routes).fn;
    const sources = {
      sources: [
        {
          path: "docs/a.md",
          sourceUrl: "https://docs.example.com/current",
          onlineProbe: { expect: ["ok page"] },
        },
        {
          path: "docs/b.md",
          sourceUrl: "https://docs.example.com/newer",
          onlineProbe: { latestPattern: "ver (\\d+)", baselineRef: "21" },
        },
        {
          path: "docs/c.md",
          sourceUrl: "https://docs.example.com/gone",
          onlineProbe: { expect: ["x"] },
        },
      ],
    };
    const normal = await checkStarterOnline({ sources, fetchImpl });
    expect(normal.ok).toBe(true);
    expect(normal.summary).toMatchObject({
      total: 3,
      current: 1,
      version_advanced: 1,
      unreachable: 1,
    });
    const strict = await checkStarterOnline({ sources, fetchImpl, strict: true });
    expect(strict.ok).toBe(false);
    expect(strict.failures).toEqual(["docs/b.md:version_advanced", "docs/c.md:unreachable"]);
    const filtered = await checkStarterOnline({
      sources,
      fetchImpl,
      sourcePaths: ["docs/a.md"],
    });
    expect(filtered.summary.total).toBe(1);
    expect(filtered.ok).toBe(true);
  });
});
