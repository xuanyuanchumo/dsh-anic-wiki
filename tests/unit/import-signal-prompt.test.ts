/**
 * 导入协作取消辅助与 systemPrompt 挂载 fail-soft 单测。
 */
import { describe, expect, it } from "vite-plus/test";
import path from "node:path";
import { assertImportActive, readImportFile } from "../../src/engines/import-signal";
import { mountSystemPromptContext } from "../../src/host/prompt-context";

describe("import signal helpers", () => {
  it("throws AW_DEGRADED for aborted signals and rethrows non-abort IO errors", async () => {
    expect(() => assertImportActive(undefined)).not.toThrow();
    expect(() => assertImportActive(new AbortController().signal, "导入")).not.toThrow();
    const controller = new AbortController();
    controller.abort();
    expect(() => assertImportActive(controller.signal, "网页抓取")).toThrow(/网页抓取已取消/);
    await expect(
      readImportFile(path.join("/no-such-dir", "missing.md"), controller.signal),
    ).rejects.toMatchObject({
      code: "AW_DEGRADED",
    });
    const anything = new AbortController().signal;
    await expect(
      readImportFile(path.join(process.cwd(), "definitely-missing-anic-file.md"), anything),
    ).rejects.toThrow();
  });
});

describe("mountSystemPromptContext", () => {
  it("returns undefined when service missing or throwing and a disposer when available", () => {
    expect(mountSystemPromptContext({}, () => "x")).toBeUndefined();
    const warnings: string[] = [];
    const throwing = {
      get: () => ({
        context: () => {
          throw new Error("host changed");
        },
      }),
    };
    expect(
      mountSystemPromptContext(throwing, () => "x", {
        warn: (message) => warnings.push(message),
      }),
    ).toBeUndefined();
    expect(warnings.join("")).toContain("systemPrompt.context 注册失败");
    let disposed = 0;
    let textFn: (() => string) | undefined;
    const okCtx = {
      get: () => ({
        context: (def: { text: () => string }) => {
          textFn = def.text;
          return () => {
            disposed += 1;
          };
        },
      }),
    };
    const dispose = mountSystemPromptContext(okCtx, () => "snapshot");
    expect(textFn?.()).toBe("snapshot");
    dispose?.();
    expect(disposed).toBe(1);
    const nonFn = { get: () => ({ context: () => 42 }) };
    expect(mountSystemPromptContext(nonFn, () => "x")).toBeUndefined();
  });
});
