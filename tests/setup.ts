/**
 * Vitest 全局 setup：清理 React Testing Library 渲染并恢复 mock。
 * 仅在 jsdom 测试中执行 DOM 清理，其他环境保持轻量。
 */
import { afterEach } from "vite-plus/test";

afterEach(async () => {
  if (typeof document !== "undefined") {
    const rtl = await import("@testing-library/react");
    rtl.cleanup();
  }
});
