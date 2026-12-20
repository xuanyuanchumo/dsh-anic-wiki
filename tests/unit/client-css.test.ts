/**
 * 工作台 CSS 与 DSH 官方 Web UI 规范回归：真实主题 token 白名单、作用域根规则、
 * hover 媒体查询、keyed reduced-motion、0.5px 中性边框与主面板顶部安全避让。
 */
import { describe, expect, it } from "vite-plus/test";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

function collectClientCss(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectClientCss(full));
    else if (entry.name.endsWith(".module.css")) out.push(full);
  }
  return out.sort();
}
const cssPaths = collectClientCss(path.resolve(process.cwd(), "src/client"));
const cssFiles = cssPaths.map((file) => readFileSync(file, "utf8"));
const css = cssFiles.join("\n");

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

  it("keeps hover inside hover media in every CSS module and reduced-motion keyed", () => {
    for (const source of cssFiles) {
      const hoverMedia = source.indexOf("@media (hover: hover)");
      const firstHover = source.indexOf(":hover");
      if (firstHover >= 0) expect(hoverMedia).toBeGreaterThan(-1);
      if (firstHover >= 0) expect(firstHover).toBeGreaterThan(hoverMedia);
    }
    const reducedBlocks = cssFiles
      .map((source) =>
        source.match(/@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*)\}\s*$/),
      )
      .filter((m): m is RegExpMatchArray => m !== null);
    expect(reducedBlocks.length).toBeGreaterThanOrEqual(2);
    for (const reduced of reducedBlocks) expect(reduced[1]).not.toContain("*");
    const workbenchCss =
      cssFiles[cssPaths.findIndex((file) => file.endsWith("workbench.module.css"))]!;
    const workbenchReduced = workbenchCss.match(
      /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*)\}\s*$/,
    );
    expect(workbenchReduced?.[1]).toContain(".root button");
    expect(cssPaths.some((file) => file.endsWith("console-panel.module.css"))).toBe(true);
  });

  it("forbids emoji glyphs and symbol-font icons in client source files", () => {
    const clientDir = path.resolve(process.cwd(), "src/client");
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(tsx?|css)$/.test(entry.name) && !entry.name.endsWith(".d.ts"))
          files.push(full);
      }
    };
    walk(clientDir);
    const emoji = /[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u;
    const variationSelector = String.fromCodePoint(0xfe0f);
    const offenders = files.filter((file) => {
      const text = readFileSync(file, "utf8");
      return emoji.test(text) || text.includes(variationSelector);
    });
    expect(offenders).toEqual([]);
    expect(files.some((file) => file.endsWith("Icon.tsx"))).toBe(true);
  });

  it("uses 0.5px hairline borders for neutral surfaces", () => {
    expect(css).not.toMatch(/border:\s*1px solid var\(--dsw-alias-border-l2/);
    expect(
      css.match(/0\.5px solid var\(--dsw-alias-border-l2/g)?.length ?? 0,
    ).toBeGreaterThanOrEqual(8);
    expect(css).toMatch(/outline:\s*var\(--dsw-focus-ring-width/);
  });
});
