/**
 * 工作台 CSS 与 DSH 官方 Web UI 规范回归：真实主题 token 白名单、作用域根规则、
 * hover 媒体查询、keyed reduced-motion、0.5px 中性边框与主面板顶部安全避让。
 */
import { describe, expect, it } from "vite-plus/test";
import { readFileSync } from "node:fs";
import path from "node:path";

const css = readFileSync(path.resolve(process.cwd(), "src/client/workbench.module.css"), "utf8");

const KNOWN_TOKENS = new Set([
  "--ds-font-family-code",
  "--dsh-composer-height",
  "--dsh-frame-top-clearance",
  "--dsw-alias-bg-base",
  "--dsw-alias-bg-layer-1",
  "--dsw-alias-bg-layer-2",
  "--dsw-alias-border-l2",
  "--dsw-alias-interactive-bg-hover",
  "--dsw-alias-label-primary",
  "--dsw-alias-label-secondary",
  "--dsw-alias-state-business-primary",
  "--dsw-alias-state-business-tertiary",
  "--dsw-alias-state-error-primary",
  "--dsw-alias-state-success-primary",
  "--dsw-alias-state-success-tertiary",
  "--dsw-alias-state-warn-label",
  "--dsw-alias-state-warn-primary",
  "--dsw-alias-state-warn-tertiary",
  "--dsw-focus-ring-width",
  "--dsw-focus-ring-color",
]);

describe("workbench.module.css DSH theme and web UI contract", () => {
  it("uses only DSH semantic tokens that exist in the host theme", () => {
    const tokens = new Set(Array.from(css.matchAll(/var\((--[a-zA-Z0-9-]+)/g), (m) => m[1]!));
    expect(tokens.size).toBeGreaterThan(10);
    const unknown = Array.from(tokens).filter((token) => !KNOWN_TOKENS.has(token));
    expect(unknown).toEqual([]);
    expect(css).toContain("--dsw-alias-state-warn-tertiary");
    expect(css).toContain("--dsw-alias-state-business-tertiary");
    expect(css).toContain("--dsw-alias-state-success-tertiary");
  });

  it("declares the plugin-owned scope root rule and host top clearance on main panel", () => {
    expect(css).toMatch(/\[data-anic-wiki\]\s*\{\s*display:\s*contents;?\s*\}/);
    const mainRule = css.match(/\.rootMain\s*\{([^}]*)\}/);
    expect(mainRule?.[1]).toContain("var(--dsh-frame-top-clearance, 0px)");
  });

  it("wraps hover rules in hover media and keeps reduced-motion selectors keyed", () => {
    const hoverMedia = css.indexOf("@media (hover: hover)");
    expect(hoverMedia).toBeGreaterThan(-1);
    expect(css.indexOf(":hover")).toBeGreaterThan(hoverMedia);

    const reduced = css.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*)\}\s*$/);
    expect(reduced).toBeTruthy();
    expect(reduced![1]).not.toContain("*");
    expect(reduced![1]).toContain(".root button");
  });

  it("uses 0.5px hairline borders for neutral surfaces", () => {
    expect(css).not.toMatch(/border:\s*1px solid var\(--dsw-alias-border-l2/);
    expect(
      css.match(/0\.5px solid var\(--dsw-alias-border-l2/g)?.length ?? 0,
    ).toBeGreaterThanOrEqual(8);
    expect(css).toMatch(/outline:\s*var\(--dsw-focus-ring-width/);
  });
});
