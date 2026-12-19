/**
 * CSS 作用域改写单测：顶层规则、逗号选择器、媒体查询穿透、keyframes 原样保留、注释清理。
 */
import { describe, expect, it } from "vite-plus/test";
import { scopeCss } from "../../build/plugins/dsh-client-loader";

describe("scopeCss", () => {
  it("scopes top-level and nested media rules while preserving keyframes blocks", () => {
    const css = `
      /* comment */
      .root, .other { color: red; }
      @media (prefers-reduced-motion: reduce) {
        .root * { transition: none; }
      }
      @keyframes spin { from { opacity: 0; } to { opacity: 1; } }
      [data-anic-wiki] .already { color: blue; }
      @supports (display: grid) { .grid { display: grid; } }
    `;
    const out = scopeCss(css);
    const compact = out.replace(/\s+/g, " ").trim();
    expect(out).not.toContain("comment");
    expect(compact).toContain("[data-anic-wiki] .root, [data-anic-wiki] .other{ color: red; }");
    expect(compact).toContain(
      "@media (prefers-reduced-motion: reduce){[data-anic-wiki] .root *{ transition: none; }}",
    );
    expect(compact).toContain("@keyframes spin{ from { opacity: 0; } to { opacity: 1; } }");
    expect(compact).toContain("[data-anic-wiki] .already{ color: blue; }");
    expect(compact).toContain(
      "@supports (display: grid){[data-anic-wiki] .grid{ display: grid; }}",
    );
    expect(out).not.toMatch(/(^|\})\s*\.root\b/);
  });

  it("returns empty for blank/comment-only CSS and keeps at-rule semicolon statements", () => {
    expect(scopeCss("/* only */  ")).toBe("");
    expect(scopeCss("@layer base;\n.a{b:c}")).toContain("@layer base;");
    expect(scopeCss("@layer base;\n.a{b:c}")).toContain("[data-anic-wiki] .a{b:c}");
  });

  it("keeps the plugin-owned scope root rule intact and never prefixes it twice", () => {
    const out = scopeCss("[data-anic-wiki]{display:contents}\n.a:hover{color:red}");
    expect(out).toContain("[data-anic-wiki]{display:contents}");
    expect(out).toContain("[data-anic-wiki] .a:hover{color:red}");
    expect(out).not.toContain("[data-anic-wiki] [data-anic-wiki]");
  });
});
