/**
 * 客户端产物契约：loader 封装、外部依赖白名单、作用域样式、体积上限与无 sourcemap。
 */
import { describe, expect, it } from "vite-plus/test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import path from "node:path";
import {
  CLIENT_BUNDLE_MAX_BYTES,
  CLIENT_BUNDLE_MAX_GZIP_BYTES,
} from "../../src/contracts/constants";

const bundlePath = path.resolve(process.cwd(), "dist/client.js");

describe("dist/client.js", () => {
  it("follows the DSH client loader contract", () => {
    expect(existsSync(bundlePath), "先运行 pnpm run build").toBe(true);
    const code = readFileSync(bundlePath, "utf8");
    expect(code).toContain("__ModuleLoader__.load");
    expect(code).toContain("id: 'dsh-anic-wiki'");
    expect(code).toContain("factory: function (require)");
    expect(code).toContain("exports.apply");
    expect(code).toContain("exports.inject");
    expect(code).toContain("conversation.view");
    expect(code).toContain("sidebar.panellist");
    expect(code).toMatch(/([`"'])main\1/);
    expect(code).toContain("exports.activate");
    expect(code).toContain("exports.deactivate");
    expect(code).toContain("[data-anic-wiki]");
    expect(code).not.toContain("sourceMappingURL");
    expect(code).not.toMatch(/\bnode:/);
    const required = new Set(
      Array.from(code.matchAll(/require\(["']([^"']+)["']\)/g), (m) => m[1]),
    );
    for (const dep of required) {
      expect(["react", "react-dom", "react/jsx-runtime", "react/jsx-dev-runtime"]).toContain(dep);
    }
    // 预算单一真相源 = src/contracts/constants.ts（FR-63/PERF-05），测试与 check-build 同源。
    expect(statSync(bundlePath).size).toBeLessThanOrEqual(CLIENT_BUNDLE_MAX_BYTES);
    expect(gzipSync(Buffer.from(code, "utf8")).length).toBeLessThanOrEqual(
      CLIENT_BUNDLE_MAX_GZIP_BYTES,
    );
  });
});
