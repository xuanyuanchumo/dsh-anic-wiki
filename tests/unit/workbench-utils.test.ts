/**
 * 工作台纯工具单测：页签切换的滚动复位与焦点策略（UX 回归）。
 * 边界：纯函数级，不依赖 React 渲染。
 */
import { describe, expect, it } from "vite-plus/test";

import { resetScrollTop, shouldMoveFocusToPanel } from "../../src/client/workbench-utils";

describe("resetScrollTop", () => {
  it("zeroes scrollTop on a scrollable node", () => {
    const node = { scrollTop: 480 };
    resetScrollTop(node);
    expect(node.scrollTop).toBe(0);
  });

  it("tolerates null/undefined targets and unreadable nodes", () => {
    expect(() => resetScrollTop(null)).not.toThrow();
    expect(() => resetScrollTop(undefined)).not.toThrow();
    const frozen = Object.freeze({ scrollTop: 10 });
    expect(() => resetScrollTop(frozen)).not.toThrow();
  });
});

describe("shouldMoveFocusToPanel", () => {
  it("moves focus for click and programmatic switches", () => {
    expect(shouldMoveFocusToPanel("click")).toBe(true);
    expect(shouldMoveFocusToPanel("programmatic")).toBe(true);
  });

  it("keeps focus on the tab strip for keyboard navigation", () => {
    expect(shouldMoveFocusToPanel("keyboard")).toBe(false);
  });
});
