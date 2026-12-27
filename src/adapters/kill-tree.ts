/**
 * 子进程树终止（PROC-2，ANIC-69）：在超时/取消时清理进程树，而不只杀直接子进程。
 *
 * 为什么需要：git 的 fetch/clone/push 会派生 `git-remote-https`/`git-remote-ssh` 等孙进程。
 * Node 在 Windows 上没有进程组语义，`child.kill()` 只终止直接子进程，孙进程会残留并继续
 * 持有网络连接与句柄；同步重试（最多 10 次）可累积成进程泄漏。
 *
 * 平台差异：
 * - POSIX：以 `detached: true` 启动后子进程成为进程组组长，用 `process.kill(-pid)` 一次性清理整组。
 * - Windows：没有进程组，使用 `taskkill /T /F /PID <pid>`（/T 递归终止整棵树）。
 *
 * 本模块把"如何清理"抽成可注入的纯逻辑，便于在任意平台单测而不真的 spawn 进程。
 */

export type KillOutcome = "tree-killed" | "pid-killed" | "already-gone" | "failed";

export interface KillProcessTreeOptions {
  pid: number | undefined;
  platform?: NodeJS.Platform;
  /** 注入：POSIX 进程组终止（默认 process.kill(-pid, signal)）。 */
  killGroup?: (pid: number, signal: NodeJS.Signals) => void;
  /** 注入：单进程终止（默认 child.kill）。 */
  killPid?: (pid: number, signal: NodeJS.Signals) => void;
  /** 注入：Windows 任务树终止（默认 taskkill /T /F /PID）。 */
  taskkillTree?: (pid: number) => Promise<number>;
}

/**
 * 终止进程树：POSIX 先试进程组、退回单 PID；Windows 走 taskkill /T 再退回单 PID。
 * 全部失败视为 already-gone（进程可能已自然退出），不抛异常——清理失败不应掩盖原始超时错误。
 */
export async function killProcessTree(options: KillProcessTreeOptions): Promise<KillOutcome> {
  const { pid } = options;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return "already-gone";
  const platform = options.platform ?? process.platform;

  if (platform === "win32") {
    const taskkill =
      options.taskkillTree ??
      (async (target: number): Promise<number> => {
        const { execFile } = await import("node:child_process");
        return await new Promise<number>((resolve) => {
          execFile(
            "taskkill",
            ["/T", "/F", "/PID", String(target)],
            { windowsHide: true, timeout: 5000 },
            (err) => resolve(err ? 1 : 0),
          );
        });
      });
    try {
      const code = await taskkill(pid);
      if (code === 0) return "tree-killed";
    } catch {
      /* 退回单 PID */
    }
  } else {
    const killGroup =
      options.killGroup ??
      ((target: number, signal: NodeJS.Signals): void => {
        process.kill(-target, signal);
      });
    try {
      killGroup(pid, "SIGKILL");
      return "tree-killed";
    } catch {
      /* 进程组不存在（未 detached）：退回单 PID */
    }
  }

  const killPid =
    options.killPid ??
    ((target: number, signal: NodeJS.Signals): void => {
      process.kill(target, signal);
    });
  try {
    killPid(pid, "SIGKILL");
    return "pid-killed";
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "ESRCH" ? "already-gone" : "failed";
  }
}
