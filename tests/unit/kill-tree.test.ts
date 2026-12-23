/**
 * 进程树终止与 git 超时清理测试（PROC-2，ANIC-69）。
 * 通过注入 killGroup/killPid/taskkillTree 在任意平台验证决策逻辑，不真的 spawn 进程。
 */
import { describe, expect, it } from "vite-plus/test";
import { killProcessTree } from "../../src/adapters/kill-tree";
import { runGit } from "../../src/adapters/git-cli";

describe("killProcessTree", () => {
  it("uses the process group on POSIX and reports tree-killed", async () => {
    const calls: Array<[string, number, string]> = [];
    const outcome = await killProcessTree({
      pid: 4321,
      platform: "linux",
      killGroup: (pid, signal) => calls.push(["group", pid, signal]),
      killPid: (pid, signal) => calls.push(["pid", pid, signal]),
    });
    expect(outcome).toBe("tree-killed");
    expect(calls).toEqual([["group", 4321, "SIGKILL"]]);
  });

  it("falls back to single pid when the POSIX group is unavailable", async () => {
    const calls: Array<[string, number, string]> = [];
    const outcome = await killProcessTree({
      pid: 100,
      platform: "linux",
      killGroup: () => {
        throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
      },
      killPid: (pid, signal) => calls.push(["pid", pid, signal]),
    });
    expect(outcome).toBe("pid-killed");
    expect(calls).toEqual([["pid", 100, "SIGKILL"]]);
  });

  it("uses taskkill /T on Windows so grandchildren are reaped", async () => {
    let taskkilled: number | undefined;
    const outcome = await killProcessTree({
      pid: 777,
      platform: "win32",
      taskkillTree: async (pid) => {
        taskkilled = pid;
        return 0;
      },
    });
    expect(outcome).toBe("tree-killed");
    expect(taskkilled).toBe(777);
  });

  it("falls back to single pid when taskkill fails on Windows", async () => {
    const calls: Array<[number, string]> = [];
    const outcome = await killProcessTree({
      pid: 888,
      platform: "win32",
      taskkillTree: async () => 1,
      killPid: (pid, signal) => calls.push([pid, signal]),
    });
    expect(outcome).toBe("pid-killed");
    expect(calls).toEqual([[888, "SIGKILL"]]);
  });

  it("treats an already-exited process as already-gone instead of failing", async () => {
    const outcome = await killProcessTree({
      pid: 999,
      platform: "linux",
      killGroup: () => {
        throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
      },
      killPid: () => {
        throw Object.assign(new Error("ESRCH"), { code: "ESRCH" });
      },
    });
    expect(outcome).toBe("already-gone");
  });

  it("ignores invalid pids", async () => {
    expect(await killProcessTree({ pid: undefined })).toBe("already-gone");
    expect(await killProcessTree({ pid: 0 })).toBe("already-gone");
    expect(await killProcessTree({ pid: -5 })).toBe("already-gone");
  });
});

describe("runGit timeout handling", () => {
  it("settles instead of hanging when the timeout is extremely short", async () => {
    // 极短超时下两条路径都合法：git 抢在计时器前完成（ok），或计时器先触发（timedOut）。
    // 本用例只断言"必须结算且结果自洽"，不断言具体分支——否则会成为负载相关的抖动源。
    const res = await runGit(["--version"], { cwd: process.cwd(), timeoutMs: 1 });
    expect(typeof res.ok).toBe("boolean");
    expect(typeof res.timedOut).toBe("boolean");
    if (res.ok) {
      expect(res.stdout.startsWith("git version ")).toBe(true);
      expect(res.timedOut).toBe(false);
    } else {
      expect(res.timedOut || res.code !== null).toBe(true);
    }
  }, 20_000);

  it("still returns successfully for a normal short git command", async () => {
    const res = await runGit(["--version"], { cwd: process.cwd(), timeoutMs: 15_000 });
    expect(res.ok).toBe(true);
    expect(res.stdout.startsWith("git version ")).toBe(true);
  }, 20_000);
});
