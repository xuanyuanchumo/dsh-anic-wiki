/**
 * runGit 进程执行边界测试：maxBuffer 超限、调用方取消与正常结算（spawn 重构后的回归护栏）。
 */
import { describe, expect, it } from "vite-plus/test";
import { runGit } from "../../src/adapters/git-cli";

describe("runGit execution guards", () => {
  it("settles with a structured error when stdout exceeds maxBuffer", async () => {
    const res = await runGit(["--version"], { cwd: process.cwd(), maxBuffer: 1 });
    expect(res.ok).toBe(false);
    expect(res.stderr).toContain("maxBuffer");
    expect(res.timedOut).toBe(false);
  });

  it("returns immediately when the caller signal is already aborted", async () => {
    const ac = new AbortController();
    ac.abort();
    const res = await runGit(["--version"], { cwd: process.cwd(), signal: ac.signal });
    expect(res.ok).toBe(false);
    expect(res.stderr).toBe("aborted");
    expect(res.signal).toBe(ac.signal);
  });

  it("passes the abort signal through on normal completion", async () => {
    const ac = new AbortController();
    const res = await runGit(["--version"], { cwd: process.cwd(), signal: ac.signal });
    expect(res.ok).toBe(true);
    expect(res.signal).toBe(ac.signal);
  });
});
