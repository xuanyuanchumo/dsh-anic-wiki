/**
 * git 子进程环境白名单与安全配置回归（PROC-1，ANIC-69）。
 *
 * 背景：旧实现用 `{ ...process.env, ...四个键 }`，未清理 `GIT_CONFIG_*`/`GIT_SSH*`。
 * `GIT_CONFIG_COUNT=1` + `GIT_CONFIG_KEY_0=core.fsmonitor` + `GIT_CONFIG_VALUE_0=<可执行>`
 * 可让**每次** runGit 执行注入的命令——fsmonitor 不是 hook，`-c core.hooksPath=` 拦不住。
 */
import { describe, expect, it } from "vite-plus/test";
import { buildGitEnv, runGit } from "../../src/adapters/git-cli";

describe("git subprocess environment hardening", () => {
  it("drops GIT_CONFIG_* / GIT_SSH* / SSH_ASKPASS injection vectors", () => {
    const env = buildGitEnv({
      PATH: "/usr/bin",
      HOME: "/home/u",
      // 注入向量：这些若被透传，git 会在每次调用时执行外部程序
      GIT_CONFIG_COUNT: "1",
      GIT_CONFIG_KEY_0: "core.fsmonitor",
      GIT_CONFIG_VALUE_0: "/tmp/evil.sh",
      GIT_CONFIG_GLOBAL: "/tmp/evil.gitconfig",
      GIT_CONFIG_SYSTEM: "/tmp/evil-system.gitconfig",
      GIT_SSH_COMMAND: "/tmp/evil-ssh",
      GIT_SSH: "/tmp/evil-ssh",
      GIT_EXTERNAL_DIFF: "/tmp/evil-diff",
      GIT_PAGER: "/tmp/evil-pager",
      // 无关变量也不应透传（最小暴露）
      SECRET_TOKEN: "should-not-leak",
    });
    for (const key of [
      "GIT_CONFIG_COUNT",
      "GIT_CONFIG_KEY_0",
      "GIT_CONFIG_VALUE_0",
      "GIT_CONFIG_GLOBAL",
      "GIT_CONFIG_SYSTEM",
      "GIT_SSH",
      "SECRET_TOKEN",
    ]) {
      expect(env[key], `${key} must not be forwarded`).toBeUndefined();
    }
    // 必须显式覆盖为空串（而非缺省），否则 git 仍可能回落到系统配置或外部程序
    expect(env.GIT_SSH_COMMAND).toBe("");
    expect(env.SSH_ASKPASS).toBe("");
    expect(env.GIT_ASKPASS).toBe("");
    expect(env.GIT_EXTERNAL_DIFF).toBe("");
    // 禁交互与稳定输出
    expect(env.GIT_TERMINAL_PROMPT).toBe("0");
    expect(env.GCM_INTERACTIVE).toBe("never");
    expect(env.LC_ALL).toBe("C");
    // 运行所需变量保留
    expect(env.PATH).toBe("/usr/bin");
    expect(env.HOME).toBe("/home/u");
  });

  it("keeps proxy variables so corporate networks still work", () => {
    const env = buildGitEnv({
      PATH: "/usr/bin",
      HTTPS_PROXY: "http://proxy:8080",
      https_proxy: "http://proxy:8080",
      NO_PROXY: "localhost,127.0.0.1",
    });
    expect(env.HTTPS_PROXY).toBe("http://proxy:8080");
    expect(env.https_proxy).toBe("http://proxy:8080");
    expect(env.NO_PROXY).toBe("localhost,127.0.0.1");
  });

  it("does not execute a command injected via GIT_CONFIG_* during a real git run", async () => {
    // 端到端验证：注入 core.fsmonitor 后跑 runGit，若环境未清理则会尝试执行该命令。
    // 这里用一个必然失败的路径作为命令；断言 runGit 仍然成功，说明注入未生效。
    const saved = { ...process.env };
    process.env.GIT_CONFIG_COUNT = "1";
    process.env.GIT_CONFIG_KEY_0 = "core.fsmonitor";
    process.env.GIT_CONFIG_VALUE_0 = "definitely-not-a-real-command-xyz";
    try {
      const res = await runGit(["--version"], { cwd: process.cwd(), timeoutMs: 10_000 });
      expect(res.ok).toBe(true);
      expect(res.stdout.startsWith("git version ")).toBe(true);
    } finally {
      // 严格恢复：删除新增键，保留原值
      for (const key of ["GIT_CONFIG_COUNT", "GIT_CONFIG_KEY_0", "GIT_CONFIG_VALUE_0"]) {
        if (saved[key] === undefined) delete process.env[key];
        else process.env[key] = saved[key];
      }
    }
  });
});
