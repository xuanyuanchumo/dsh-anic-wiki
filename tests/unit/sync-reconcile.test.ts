/** 同步后对账判定单测（FR-60）：仅 pulled 触发重建，其余状态不触发，异常向上抛出由调用方降级。 */
import { describe, expect, it } from "vite-plus/test";
import { reconcileAfterSync } from "../../src/host/sync-reconcile";

describe("reconcileAfterSync", () => {
  it("runs rebuild only for pulled results", async () => {
    const calls: string[] = [];
    const rebuild = async () => {
      calls.push("rebuild");
    };
    for (const status of [
      "idle",
      "pushed",
      "conflict",
      "degraded",
      "blocked",
      "disabled",
    ] as const) {
      expect(await reconcileAfterSync({ status }, rebuild)).toBe(false);
    }
    expect(calls).toEqual([]);
    expect(await reconcileAfterSync({ status: "pulled" }, rebuild)).toBe(true);
    expect(calls).toEqual(["rebuild"]);
  });

  it("propagates rebuild failures to the caller", async () => {
    await expect(
      reconcileAfterSync({ status: "pulled" }, async () => {
        throw new Error("index offline");
      }),
    ).rejects.toThrow("index offline");
  });
});
