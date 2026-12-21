/**
 * 清理顺序、排空超时、幂等与故障容错测试（RuntimeLifecycle + createRuntimeCleanup）。
 * 依据：DSH KB cordis-tutorial/02-lifecycle-and-effects（异步 disposer 需同链顺序等待）。
 */
import { describe, expect, it } from "vite-plus/test";
import { createRuntimeCleanup, RuntimeLifecycle } from "../../src/host/runtime-lifecycle";

describe("runtime cleanup orchestration", () => {
  it("detaches registrations in reverse order, drains in-flight tools, then closes stores once", async () => {
    const order: string[] = [];
    const warnings: string[] = [];
    const lifecycle = new RuntimeLifecycle({ drainTimeoutMs: 1000 });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tool = lifecycle.run("awiki_compile", async () => {
      order.push("tool-start");
      await gate;
      order.push("tool-end");
    });
    await Promise.resolve();
    const cleanup = createRuntimeCleanup({
      lifecycle,
      logger: { warn: (message) => warnings.push(message) },
      disposers: [
        () => order.push("dispose:settings"),
        async () => {
          await Promise.resolve();
          order.push("dispose:tools");
        },
      ],
      session: {
        dispose: async () => {
          order.push("session");
        },
      },
      worker: {
        stop: async () => {
          order.push("worker");
        },
      },
      observability: {
        dispose: async () => {
          order.push("observability");
        },
      },
      errorBook: {
        flush: async () => {
          order.push("error-book");
        },
      },
      index: {
        close: () => {
          order.push("index-close");
        },
      },
    });
    const first = cleanup();
    const second = cleanup();
    expect(first).toBe(second);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual(["tool-start", "dispose:tools", "dispose:settings", "session", "worker"]);
    expect(lifecycle.state).toBe("draining");
    release();
    await first;
    await tool;
    expect(order).toEqual([
      "tool-start",
      "dispose:tools",
      "dispose:settings",
      "session",
      "worker",
      "tool-end",
      "observability",
      "error-book",
      "index-close",
    ]);
    expect(warnings).toEqual([]);
    expect(lifecycle.state).toBe("drained");
    await cleanup();
    expect(order.filter((step) => step === "index-close")).toHaveLength(1);
  });

  it("logs drain timeout and per-step failures without rejecting cleanup", async () => {
    const warnings: string[] = [];
    const lifecycle = new RuntimeLifecycle({ drainTimeoutMs: 5 });
    void lifecycle.run("stuck-tool", () => new Promise(() => undefined));
    const cleanup = createRuntimeCleanup({
      lifecycle,
      logger: { warn: (message) => warnings.push(message) },
      disposers: [
        () => {
          throw new Error("unregister boom");
        },
      ],
      index: {
        close: () => {
          throw new Error("close boom");
        },
      },
    });
    await expect(cleanup()).resolves.toBeUndefined();
    const joined = warnings.join("\n");
    expect(joined).toContain("释放宿主注册失败");
    expect(joined).toContain("卸载排空超时（剩余 1 个在途操作）");
    expect(joined).toContain("释放证据索引失败");
    expect(lifecycle.state).toBe("drained");
  });
});
