/**
 * 凭据泄露门禁单测（SEC-01/SEC-06/MNT-03）：覆盖规则命中、占位符放行、
 * 扫描范围豁免与 fail-closed 语义。
 * 边界：纯函数级测试，不读真实仓库、不改文件、不联网。
 */
import { describe, expect, it } from "vite-plus/test";

import {
  SECRET_RULES,
  isPlaceholderHit,
  isScannable,
  scanRepo,
  scanText,
} from "../../scripts/check-secrets.mjs";

describe("check-secrets rules", () => {
  it("flags an npm registry auth token and never treats it as a placeholder", () => {
    const hits = scanText("//registry.npmjs.org/:_authToken=abcdef1234567890");
    expect(hits).toEqual([{ line: 1, rule: "npmrc-auth-token" }]);
  });

  it("flags GitHub, AWS, Google, Slack, PEM and bearer credentials", () => {
    const text = [
      "token ghp_abcdefghijklmnopqrstuvwx",
      "pat github_pat_abcdefghijklmnopqrstu",
      "aws AKIAABCDEFGHIJKLMNOP",
      "google AIzaabcdefghijklmnopqrstuvwxyz012345678",
      "slack xoxb-1234567890-abcdef",
      "-----BEGIN RSA PRIVATE KEY-----",
      "Authorization: Bearer abcdefghijklmnopqrstuvwxyz",
    ].join("\n");
    const ids = scanText(text).map((h) => h.rule);
    expect(ids).toContain("github-token");
    expect(ids).toContain("github-pat");
    expect(ids).toContain("aws-access-key");
    expect(ids).toContain("google-api-key");
    expect(ids).toContain("slack-token");
    expect(ids).toContain("private-key-block");
    expect(ids).toContain("generic-bearer");
  });

  it("allows documented placeholders instead of failing closed", () => {
    for (const value of [
      "<TOKEN>",
      "$NPM_TOKEN",
      "${NPM_TOKEN}",
      "***",
      "REDACTED",
      "your-token",
    ]) {
      expect(isPlaceholderHit(`//registry.npmjs.org/:_authToken=${value}`)).toBe(true);
      expect(scanText(`//registry.npmjs.org/:_authToken=${value}`)).toEqual([]);
    }
  });

  it("reports accurate 1-based line numbers and keeps rule ids unique", () => {
    const text = ["ok", "ok", "AKIAABCDEFGHIJKLMNOP"].join("\n");
    expect(scanText(text)).toEqual([{ line: 3, rule: "aws-access-key" }]);
    const ids = SECRET_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("exempts tests/ and the gate script itself but keeps configs in scope", () => {
    expect(isScannable("tests/unit/core.test.ts")).toBe(false);
    expect(isScannable("scripts/check-secrets.mjs")).toBe(false);
    expect(isScannable(".npmrc")).toBe(true);
    expect(isScannable("package.json")).toBe(true);
    expect(isScannable("docs/README.md")).toBe(true);
    expect(isScannable("src/index.ts")).toBe(true);
    // 二进制/生成物不在文本白名单内
    expect(isScannable("dist/host.js")).toBe(false);
  });

  it("scans a real directory and returns structured findings", () => {
    const { findings, scanned } = scanRepo();
    expect(scanned).toBeGreaterThan(0);
    // 仓库当前必须是无泄露状态；若失败，输出会指出文件与规则（不回显明文）。
    expect(findings.map((f) => `${f.path}:${f.line} ${f.rule}`)).toEqual([]);
  });
});
