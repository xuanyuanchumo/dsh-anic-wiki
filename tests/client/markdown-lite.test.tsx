// @vitest-environment jsdom
/**
 * 轻量安全 Markdown 渲染单测：标题大纲 id 对齐、列表/代码/引用/加粗、原始 HTML 不执行、非 http(s) 链接拒绝。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { cleanup, render } from "@testing-library/react";
import { MarkdownLite, extractOutline } from "../../src/client/views/MarkdownLite";

afterEach(() => cleanup());

const SAMPLE = [
  "# 标题一",
  "",
  "这是 **加粗** 与 `inline` 文本。",
  "",
  "## 标题二",
  "",
  "- 列表项 A",
  "- 列表项 B",
  "",
  "```ts",
  "const a = 1 < 2;",
  "```",
  "",
  "> 引用内容",
  "",
  "[安全链接](https://dev.java/learn/) 与 [坏链接](javascript:alert(1))",
  "",
  "<img src=x onerror=alert(1)> <script>alert(1)</script>",
].join("\n");

describe("MarkdownLite safe renderer", () => {
  it("renders safe markdown blocks and aligns outline ids with heading ids", () => {
    const outline = extractOutline(SAMPLE, "t");
    expect(outline).toEqual([
      { id: "t-h0", level: 1, text: "标题一" },
      { id: "t-h1", level: 2, text: "标题二" },
    ]);
    const { container } = render(<MarkdownLite text={SAMPLE} idPrefix="t" />);
    expect(container.querySelector("#t-h0")?.textContent).toBe("标题一");
    expect(container.querySelector("#t-h1")?.textContent).toBe("标题二");
    expect(container.querySelector("ul li")?.textContent).toBe("列表项 A");
    expect(container.querySelector("strong")?.textContent).toBe("加粗");
    expect(container.querySelector("pre code")?.textContent).toContain("const a = 1 < 2;");
    expect(container.querySelector("blockquote")?.textContent).toContain("引用内容");
    const links = Array.from(container.querySelectorAll("a"));
    expect(links).toHaveLength(1);
    expect(links[0]?.getAttribute("href")).toBe("https://dev.java/learn/");
    expect(links[0]?.getAttribute("rel")).toContain("noopener");
    // 原始 HTML 作为纯文本展示，不产生可执行节点
    expect(container.querySelector("script")).toBeNull();
    expect(container.querySelector("img")).toBeNull();
    expect(container.textContent).toContain("<script>alert(1)</script>");
    expect(container.innerHTML).not.toContain("<script>");
  });
});
