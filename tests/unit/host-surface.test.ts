/**
 * Host 插件入口包面纪律测试：只允许 Loader 四符号 name / inject / Config / apply。
 * 依据：DSH KB defensive-patterns/package-surface（函数插件入口无第五导出、无默认导出）。
 */
import { describe, expect, it } from "vite-plus/test";
import * as plugin from "../../src/index";
import { RuntimeLifecycle } from "../../src/host/runtime-lifecycle";

describe("host plugin surface", () => {
  it("exports exactly name, inject, Config and apply (no default or helper exports)", () => {
    expect(Object.keys(plugin).sort()).toEqual(["Config", "apply", "inject", "name"]);
    expect("default" in plugin).toBe(false);
    expect(plugin.name).toBe("dsh-anic-wiki");
    expect(plugin.inject).toEqual(["tools"]);
    expect(typeof plugin.apply).toBe("function");
  });
});

describe("RuntimeLifecycle state machine", () => {
  it("tracks in-flight operations, merges host signal and rejects new calls once draining", async () => {
    const lifecycle = new RuntimeLifecycle({ drainTimeoutMs: 500 });
    const external = new AbortController();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running = lifecycle.run("awiki_search", async () => {
      const exec = lifecycle.withSignal({ agent: { id: "a" }, signal: external.signal }) as {
        signal: AbortSignal;
        agent: { id: string };
      };
      expect(exec.agent.id).toBe("a");
      expect(exec.signal.aborted).toBe(false);
      await gate;
      return exec.signal.aborted;
    });
    expect(lifecycle.pending).toBe(1);
    expect(lifecycle.state).toBe("active");
    const draining = lifecycle.drain();
    expect(lifecycle.state).toBe("draining");
    await expect(lifecycle.run("awiki_import", async () => "x")).rejects.toMatchObject({
      code: "AW_DEGRADED",
    });
    release();
    await expect(running).resolves.toBe(true);
    const result = await draining;
    expect(result).toEqual({ drained: true, remaining: 0, timedOut: false });
    expect(lifecycle.state).toBe("drained");
    expect(lifecycle.pending).toBe(0);
  });

  it("returns the same drain promise for concurrent disposal and logs timeout without hanging", async () => {
    const lifecycle = new RuntimeLifecycle({ drainTimeoutMs: 10 });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const running = lifecycle.run("slow", () => gate);
    const first = lifecycle.drain();
    const second = lifecycle.drain();
    expect(first).toBe(second);
    const result = await first;
    expect(result.drained).toBe(false);
    expect(result.timedOut).toBe(true);
    expect(result.remaining).toBe(1);
    lifecycle.complete();
    expect(lifecycle.state).toBe("drained");
    release();
    await running;
    expect(lifecycle.pending).toBe(0);
  });

  it("forwards caller abort signal through withSignal without mutating exec", () => {
    const lifecycle = new RuntimeLifecycle();
    const controller = new AbortController();
    const original = { agent: { id: "a" }, signal: controller.signal };
    const wrapped = lifecycle.withSignal(original) as { signal: AbortSignal };
    expect(wrapped).not.toBe(original);
    expect(original.signal).toBe(controller.signal);
    controller.abort();
    expect(wrapped.signal.aborted).toBe(true);
  });
});
