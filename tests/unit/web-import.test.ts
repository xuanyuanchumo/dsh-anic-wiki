/**
 * 网页导入与来源元数据测试：URL 防御、HTML→文本、宿主 WebFetcher 边界与来源标签。
 */
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import {
  htmlToText,
  isBlockedWebHost,
  prepareWebDocument,
  setWebHostResolver,
  validateWebUrl,
} from "../../src/engines/import-web";
import {
  describeDocumentSource,
  isDocumentSourceType,
  normalizeDocumentSourceType,
  sanitizeSourceMeta,
} from "../../src/shared/document-source";
import type { WebFetcher, WebFetchOutcome } from "../../src/engines/import-types";
import { DomainError } from "../../src/contracts/errors";

/**
 * 测试用 DNS 解析器：文档里的 example.com 等为虚构域名，真实解析不可用。
 * 统一解析为公网文档地址段 203.0.113.10（TEST-NET-3 在 isNonPublicIPv4 中是被拒绝的！）
 * —— 为保证"公网"语义，这里用 198.51.100.x 之外的可用公网地址 93.184.216.34。
 * 受限域名（127.0.0.1 等）仍由字面量或测试内的显式分支覆盖。
 */
const PUBLIC_TEST_IP = "93.184.216.34";
beforeAll(() => {
  setWebHostResolver(async (hostname: string) => {
    if (hostname === "rebind.example.com") return ["93.184.216.34", "127.0.0.1"];
    if (hostname === "intranet.example.com") return ["10.0.0.7"];
    if (hostname === "unresolvable.example.com") throw new Error("ENOTFOUND");
    return [PUBLIC_TEST_IP];
  });
});
afterAll(() => {
  setWebHostResolver(undefined);
});

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    return err instanceof DomainError ? err.code : "NON_DOMAIN";
  }
  return undefined;
}

async function errorCodeAsync(fn: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await fn();
  } catch (err) {
    return err instanceof DomainError ? err.code : "NON_DOMAIN";
  }
  return undefined;
}

describe("web URL validation", () => {
  it("accepts public http/https and strips fragments", () => {
    const ok = validateWebUrl(" https://Example.com/docs/guide?q=1#section ");
    expect(ok.requestedUrl).toBe("https://Example.com/docs/guide?q=1#section");
    expect(ok.url.href).toBe("https://example.com/docs/guide?q=1");
    expect(validateWebUrl("http://example.com").url.protocol).toBe("http:");
  });

  it("blocks IPv6-embedded IPv4 forms and non-public IPv4 ranges", () => {
    const blocked = [
      "http://[::ffff:127.0.0.1]/x",
      "http://[::ffff:169.254.169.254]/latest/meta-data",
      "http://[::7f00:1]/x",
      "http://[64:ff9b::7f00:1]/x",
      "http://[2002:7f00:1::]/x",
      "http://[2001:0:4136:e378:8000:63bf:3fff:fdd2]/x",
      "http://[2001:db8::1]/x",
      "http://[fe80::1]/x",
      "http://[fec0::1]/x",
      "http://[fd12:3456::1]/x",
      "http://[ff02::1]/x",
      "http://[::]/x",
      "http://[64:ff9b:1::a00:1]/x",
      "http://[64:ff9b:1:1::1]/x",
      "http://[::ffff:0:127.0.0.1]/x",
      "http://[::2:0:0:1]/x",
      "http://[5f00::1]/x",
      "http://[2001:4:112::1]/x",
      "http://[2620:4f:8000::1]/x",
      "http://[100::1]/x",
      "http://[2001:2::1]/x",
      "http://[2001:10::1]/x",
      "http://[2001:20::1]/x",
      "http://[3fff::1]/x",
      "http://[3fff:fff:ffff::1]/x",
      "http://198.18.0.1/x",
      "http://192.0.2.1/x",
      "http://192.88.99.1/x",
      "http://198.51.100.1/x",
      "http://203.0.113.1/x",
      "http://192.0.0.8/x",
      "http://192.31.196.1/x",
      "http://192.52.193.1/x",
      "http://192.175.48.1/x",
    ];
    for (const url of blocked) {
      expect(
        errorCode(() => validateWebUrl(url)),
        url,
      ).toBe("AW_PATH_DENIED");
    }
    const allowed = [
      "http://[::ffff:8.8.8.8]/x",
      "http://[2001:4860:4860::8888]/x",
      "http://[2404:6800:4005:80b::200e]/x",
      "http://8.8.8.8/x",
      "http://203.0.114.1/x",
      "http://[5f01::1]/x",
      "http://192.31.197.1/x",
      "http://[::ffff:0:8.8.8.8]/x",
    ];
    for (const url of allowed) {
      expect(
        errorCode(() => validateWebUrl(url)),
        url,
      ).toBeUndefined();
    }
    expect(isBlockedWebHost("::1")).toBe(true);
    expect(isBlockedWebHost("not:an:ipv6")).toBe(true);
  });

  it("rejects invalid schemes, credentials, private/metadata hosts and lengths", () => {
    expect(errorCode(() => validateWebUrl(""))).toBe("AW_BAD_REQUEST");
    expect(errorCode(() => validateWebUrl("not a url"))).toBe("AW_BAD_REQUEST");
    expect(errorCode(() => validateWebUrl("ftp://example.com/a"))).toBe("AW_BAD_REQUEST");
    expect(errorCode(() => validateWebUrl("file:///etc/passwd"))).toBe("AW_BAD_REQUEST");
    expect(errorCode(() => validateWebUrl("https://user:pass@example.com"))).toBe("AW_PATH_DENIED");
    expect(errorCode(() => validateWebUrl("http://localhost:8080"))).toBe("AW_PATH_DENIED");
    expect(errorCode(() => validateWebUrl("https://app.localhost/x"))).toBe("AW_PATH_DENIED");
    expect(errorCode(() => validateWebUrl("http://127.0.0.1/x"))).toBe("AW_PATH_DENIED");
    expect(errorCode(() => validateWebUrl("http://10.0.0.2/x"))).toBe("AW_PATH_DENIED");
    expect(errorCode(() => validateWebUrl("http://172.16.5.4/x"))).toBe("AW_PATH_DENIED");
    expect(errorCode(() => validateWebUrl("http://192.168.1.1/x"))).toBe("AW_PATH_DENIED");
    expect(errorCode(() => validateWebUrl("http://169.254.169.254/latest/meta-data"))).toBe(
      "AW_PATH_DENIED",
    );
    expect(errorCode(() => validateWebUrl("http://metadata.google.internal/x"))).toBe(
      "AW_PATH_DENIED",
    );
    expect(errorCode(() => validateWebUrl("http://[::1]/x"))).toBe("AW_PATH_DENIED");
    expect(errorCode(() => validateWebUrl(`https://example.com/${"a".repeat(2048)}`))).toBe(
      "AW_BAD_REQUEST",
    );
    expect(isBlockedWebHost("service.internal")).toBe(true);
    expect(isBlockedWebHost("100.64.1.1")).toBe(true);
    expect(isBlockedWebHost("8.8.8.8")).toBe(false);
  });
});

describe("htmlToText and prepareWebDocument", () => {
  it("extracts title and block text removing scripts/styles/entities", () => {
    const out = htmlToText(
      "<html><head><title>Java &amp; Docs</title><style>.x{color:red}</style></head><body><!-- c --><h1>Java 17</h1><script>alert(1)</script><p>密封类&nbsp;与接口 &lt;T&gt; &#x4E2D;</p><noscript>no</noscript></body></html>",
    );
    expect(out.title).toBe("Java & Docs");
    expect(out.text).toContain("Java 17");
    expect(out.text).toContain("密封类 与接口 <T> 中");
    expect(out.text).not.toContain("alert(1)");
    expect(out.text).not.toContain("color:red");
    expect(out.text).not.toContain("no");
  });

  it("drops unclosed hidden tags instead of leaking script or style text", () => {
    const script = htmlToText(
      "<p>开头可见</p><script>const leaked = 'SECRET_SCRIPT';<p>脚本后</p>",
    );
    expect(script.text).toBe("开头可见");
    expect(script.text).not.toContain("SECRET_SCRIPT");
    const style = htmlToText(
      "<head><title>A &amp; B</title></head><body><p>正文</p></body><style>.x{color:red}",
    );
    expect(style.title).toBe("A & B");
    expect(style.text).toBe("正文");
    expect(style.text).not.toContain("color:red");
    const svg = htmlToText("<p>前</p><svg><text>SVG_LEAK</text>");
    expect(svg.text).toBe("前");
  });

  it("prepares a web document with metadata via a host fetcher", async () => {
    const fetcher: WebFetcher = {
      fetch: async (url) => ({
        ok: true,
        url: `${url}#ignored`,
        statusCode: 200,
        kind: "html",
        content: "<title>官方规范</title><p>Java 21 虚拟线程指南</p>",
        truncated: false,
      }),
    };
    const prepared = await prepareWebDocument(fetcher, "https://docs.example.com/java#top", {
      maxSourceBytes: 4096,
      nowIso: "2026-12-20T08:00:00.000Z",
    });
    expect(prepared.sourceUrl).toBe("https://docs.example.com/java");
    expect(prepared.docId).toMatch(/^[a-f0-9]{16}$/);
    expect(prepared.text).toContain("Java 21 虚拟线程指南");
    expect(prepared.sourceMeta).toEqual({
      sourceUrl: "https://docs.example.com/java",
      requestedUrl: "https://docs.example.com/java#top",
      siteDomain: "docs.example.com",
      pageTitle: "官方规范",
      fetchedAt: "2026-12-20T08:00:00.000Z",
      statusCode: 200,
      truncated: false,
      contentType: "text/html",
    });
    expect(prepared.sourceName).toBe("官方规范 - docs.example.com");
  });

  it("maps fetch failures and unsafe redirects to explicit domain errors", async () => {
    const base = { maxSourceBytes: 4096, nowIso: "2026-12-20T08:00:00.000Z" };
    const failing: WebFetcher = {
      fetch: async () => ({ ok: false, reason: "boom", code: "ENET" }),
    };
    expect(
      await errorCodeAsync(() => prepareWebDocument(failing, "https://example.com", base)),
    ).toBe("AW_IMPORT_UNSUPPORTED");

    const throwing: WebFetcher = {
      fetch: async () => {
        throw Object.assign(new Error("offline"), { code: "EHOST" });
      },
    };
    expect(
      await errorCodeAsync(() => prepareWebDocument(throwing, "https://example.com", base)),
    ).toBe("AW_IMPORT_UNSUPPORTED");

    const redirectToLocal: WebFetcher = {
      fetch: async () =>
        ({
          ok: true,
          url: "http://127.0.0.1/internal",
          statusCode: 200,
          kind: "text",
          content: "secret",
          truncated: false,
        }) satisfies WebFetchOutcome,
    };
    expect(
      await errorCodeAsync(() => prepareWebDocument(redirectToLocal, "https://example.com", base)),
    ).toBe("AW_PATH_DENIED");

    const notFound: WebFetcher = {
      fetch: async () => ({
        ok: true,
        url: "https://example.com",
        statusCode: 404,
        kind: "text",
        content: "missing",
        truncated: false,
      }),
    };
    expect(
      await errorCodeAsync(() => prepareWebDocument(notFound, "https://example.com", base)),
    ).toBe("AW_IMPORT_UNSUPPORTED");

    const empty: WebFetcher = {
      fetch: async () => ({
        ok: true,
        url: "https://example.com",
        statusCode: 200,
        kind: "html",
        content: "<script>only</script>",
        truncated: false,
      }),
    };
    expect(await errorCodeAsync(() => prepareWebDocument(empty, "https://example.com", base))).toBe(
      "AW_IMPORT_UNSUPPORTED",
    );

    const huge: WebFetcher = {
      fetch: async () => ({
        ok: true,
        url: "https://example.com",
        statusCode: 200,
        kind: "text",
        content: "x".repeat(5000),
        truncated: false,
      }),
    };
    expect(await errorCodeAsync(() => prepareWebDocument(huge, "https://example.com", base))).toBe(
      "AW_IMPORT_TOO_LARGE",
    );
  });
});

describe("document source metadata", () => {
  it("sanitizes whitelisted fields and describes source labels", () => {
    expect(isDocumentSourceType("web")).toBe(true);
    expect(isDocumentSourceType("other")).toBe(false);
    expect(normalizeDocumentSourceType("bogus")).toBe("file");
    expect(normalizeDocumentSourceType("workspace_scan")).toBe("workspace_scan");
    expect(
      sanitizeSourceMeta({
        sourceUrl: "https://example.com/a",
        siteDomain: "example.com",
        pageTitle: "Title",
        fetchedAt: "2026-12-20T08:00:00.000Z",
        statusCode: 200,
        truncated: true,
        workspaceName: "demo",
        workspaceHash: "abc",
        scannedFiles: ["package.json", "package.json", "../bad\nname", "README.md", 123],
        secretPath: "/home/user/secret",
        sourcePath: "/local/abs",
        extra: "drop",
      }),
    ).toEqual({
      sourceUrl: "https://example.com/a",
      siteDomain: "example.com",
      pageTitle: "Title",
      fetchedAt: "2026-12-20T08:00:00.000Z",
      statusCode: 200,
      truncated: true,
      workspaceName: "demo",
      workspaceHash: "abc",
      scannedFiles: ["package.json", "README.md"],
    });
    expect(sanitizeSourceMeta(null)).toEqual({});
    expect(sanitizeSourceMeta({ statusCode: 100000, truncated: "yes" })).toEqual({});
    expect(
      describeDocumentSource("web", { siteDomain: "example.com", pageTitle: "T", fetchedAt: "t" }),
    ).toBe("网页 example.com《T》，抓取于 t");
    expect(
      describeDocumentSource("workspace_scan", {
        workspaceName: "demo",
        workspaceHash: "abcdef0123456789",
      }),
    ).toBe("工作区基线 demo（abcdef012345）");
    expect(describeDocumentSource("session_review", undefined)).toBe("会话复盘候选");
    expect(describeDocumentSource(undefined, undefined)).toBe("本地文件");
  });
});

describe("SSRF hardening", () => {
  const base = { maxSourceBytes: 4096, nowIso: "2026-12-20T08:00:00.000Z" };
  const okFetcher = (url: string, content = "<p>正文</p>"): WebFetcher => ({
    fetch: async () => ({
      ok: true,
      url,
      statusCode: 200,
      kind: "html",
      content,
      truncated: false,
    }),
  });

  it("rejects domains that resolve to loopback or private ranges", async () => {
    // 只看字面量的话 intranet.example.com 完全无害；必须靠解析结果判定。
    expect(
      await errorCodeAsync(() =>
        prepareWebDocument(
          okFetcher("https://intranet.example.com/a"),
          "https://intranet.example.com/a",
          base,
        ),
      ),
    ).toBe("AW_PATH_DENIED");
  });

  it("rejects when any resolved address is blocked (DNS rebinding shape)", async () => {
    expect(
      await errorCodeAsync(() =>
        prepareWebDocument(
          okFetcher("https://rebind.example.com/a"),
          "https://rebind.example.com/a",
          base,
        ),
      ),
    ).toBe("AW_PATH_DENIED");
  });

  it("fails closed when the host cannot be resolved", async () => {
    expect(
      await errorCodeAsync(() =>
        prepareWebDocument(
          okFetcher("https://unresolvable.example.com/a"),
          "https://unresolvable.example.com/a",
          base,
        ),
      ),
    ).toBe("AW_PATH_DENIED");
  });

  it("rejects cross-host redirects instead of validating only the final hop", async () => {
    // 公网 302 → 另一个主机：即使最终地址合规，中间跳可能已打过内网，故 fail-closed。
    expect(
      await errorCodeAsync(() =>
        prepareWebDocument(
          okFetcher("https://other.example.org/final"),
          "https://example.com/start",
          base,
        ),
      ),
    ).toBe("AW_PATH_DENIED");
  });

  it("rejects cross-protocol downgrade redirects", async () => {
    expect(
      await errorCodeAsync(() =>
        prepareWebDocument(
          okFetcher("http://example.com/start"),
          "https://example.com/start",
          base,
        ),
      ),
    ).toBe("AW_PATH_DENIED");
  });

  it("rejects cross-port redirects on the same host (origin boundary)", async () => {
    expect(
      await errorCodeAsync(() =>
        prepareWebDocument(
          okFetcher("https://example.com:8443/start"),
          "https://example.com/start",
          base,
        ),
      ),
    ).toBe("AW_PATH_DENIED");
  });

  it("honors the explicit resolveHost option over the global resolver", async () => {
    expect(
      await errorCodeAsync(() =>
        prepareWebDocument(
          okFetcher("https://explicit.example.com/a"),
          "https://explicit.example.com/a",
          { ...base, resolveHost: async () => ["10.0.0.7"] },
        ),
      ),
    ).toBe("AW_PATH_DENIED");
    const prepared = await prepareWebDocument(
      okFetcher("https://explicit.example.com/a"),
      "https://explicit.example.com/a",
      { ...base, resolveHost: async () => ["93.184.216.34"] },
    );
    expect(prepared.sourceUrl).toBe("https://explicit.example.com/a");
  });

  it("still accepts same-host single-hop fetches", async () => {
    const prepared = await prepareWebDocument(
      okFetcher("https://example.com/a"),
      "https://example.com/a",
      base,
    );
    expect(prepared.sourceUrl).toBe("https://example.com/a");
  });
});
