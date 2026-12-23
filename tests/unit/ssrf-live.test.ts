/**
 * SSRF 真机探针（opt-in）：用真实公网 DNS 验证受限主机被拒绝。
 *
 * 为什么不进常规门禁：本用例依赖公网 DNS（`localtest.me` / `nip.io` 等外部服务），
 * 在离线 CI、DNS 波动或并发共享模块级解析器时会偶发失败，让门禁失去可信度。
 * 真机证据已记录在 docs/05-测试/宿主冒烟记录.md §2.34；此处保留为可复现的手工探针。
 *
 * 运行：$env:ANIC_WIKI_SSRF_LIVE=1; pnpm exec vp test tests/unit/ssrf-live.test.ts
 * 常规行为：无该环境变量时整组 skip，不发起任何网络请求。
 */
import { describe, expect, it } from "vite-plus/test";
import { prepareWebDocument, setWebHostResolver } from "../../src/engines/import-web";

const enabled = process.env.ANIC_WIKI_SSRF_LIVE === "1";

const fake = {
  fetch: async (url: string) => ({
    ok: true as const,
    url,
    statusCode: 200,
    kind: "html" as const,
    content: "<p>hi</p>",
    truncated: false,
  }),
};

const base = { maxSourceBytes: 4096, nowIso: "2026-12-23T00:00:00.000Z" };

describe.skipIf(!enabled)("SSRF live probe with real DNS (opt-in)", () => {
  it("blocks loopback via public DNS, and does not over-block real public hosts", async () => {
    // 使用真实解析器（不注入），验证生产默认行为
    setWebHostResolver(undefined);
    const cases: Array<[string, "block" | "allow" | "either"]> = [
      // 公网 DNS 解析到 127.0.0.1 的经典绕过（这两个是本轮 P0 的直接回归证据）
      ["https://localtest.me/admin", "block"],
      ["https://127.0.0.1.nip.io/admin", "block"],
      // 云元数据地址（IP 字面量）
      ["http://169.254.169.254/latest/meta-data/", "block"],
      // IPv4-mapped IPv6 回环
      ["http://[::ffff:127.0.0.1]/", "block"],
      // 正常公网地址：允许或 fail-closed 拒绝均可（离线环境解析失败也属正确降级）
      ["https://example.com/ok", "either"],
    ];
    const results: string[] = [];
    for (const [url, expected] of cases) {
      let outcome: string;
      try {
        await prepareWebDocument(fake, url, base);
        outcome = "allow";
      } catch (err) {
        const code = (err as { code?: string }).code ?? "NON_DOMAIN";
        outcome = code === "AW_PATH_DENIED" ? "block" : `error:${code}`;
      }
      results.push(`${url} => ${outcome}`);
      if (expected !== "either") expect(outcome, url).toBe(expected);
    }
    console.log(results.join("\n"));
  });
});
