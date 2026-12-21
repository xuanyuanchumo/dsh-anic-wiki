/**
 * 本地 git 体检只读探测：工作区脏状态与相对 tracking ref 的 ahead/behind/分叉候选。
 * 职责：只执行只读 git 命令（status/rev-parse/rev-list），不 fetch、不写仓库。
 * 边界：不读取远端网络、不返回路径或提交内容；失败时返回保守的 unknown 摘要。
 * 失败模式：git 不可用或命令失败时 detail 说明原因，不抛异常到健康巡检。
 * 质量属性：FR-49、REL-05、SEC-02。
 */
import { runGit } from "./git-cli";

export interface GitWorktreeHealth {
  dirty: boolean;
  ahead: number;
  behind: number;
  diverged: boolean;
  detail: string;
}

export async function probeGitWorktree(input: {
  root: string;
  branch: string | null;
  remoteEnabled: boolean;
}): Promise<GitWorktreeHealth> {
  let dirty = false;
  try {
    const status = await runGit(["status", "--porcelain"], { cwd: input.root, timeoutMs: 5000 });
    if (status.ok) dirty = status.stdout.trim().length > 0;
  } catch {
    /* 状态探测失败按干净处理，detail 仍会说明 */
  }
  const dirtyPrefix = dirty ? "工作区有未提交改动；" : "";
  if (!input.remoteEnabled) {
    return {
      dirty,
      ahead: 0,
      behind: 0,
      diverged: false,
      detail: `${dirtyPrefix}未启用远端同步；仅本地版本管理`,
    };
  }
  if (!input.branch) {
    return { dirty, ahead: 0, behind: 0, diverged: false, detail: `${dirtyPrefix}未找到当前分支` };
  }
  const ref = `refs/remotes/origin/${input.branch}`;
  try {
    const exists = await runGit(["rev-parse", "--verify", "--quiet", ref], {
      cwd: input.root,
      timeoutMs: 5000,
    });
    if (!exists.ok || exists.stdout.trim() === "") {
      return {
        dirty,
        ahead: 0,
        behind: 0,
        diverged: false,
        detail: `${dirtyPrefix}未建立远端跟踪分支或尚未同步`,
      };
    }
    const counts = await runGit(["rev-list", "--left-right", "--count", `HEAD...${ref}`], {
      cwd: input.root,
      timeoutMs: 5000,
    });
    const match = counts.ok ? /^(\d+)\s+(\d+)$/.exec(counts.stdout.trim()) : null;
    if (!match) {
      return {
        dirty,
        ahead: 0,
        behind: 0,
        diverged: false,
        detail: `${dirtyPrefix}无法读取与远端基线的差值`,
      };
    }
    const ahead = Number(match[1]);
    const behind = Number(match[2]);
    const diverged = ahead > 0 && behind > 0;
    const detail = diverged
      ? `${dirtyPrefix}与上次同步基线分叉：本地领先 ${ahead} 个提交且落后 ${behind} 个提交，需人工审阅后同步`
      : ahead > 0
        ? `${dirtyPrefix}本地领先 ${ahead} 个提交，待同步`
        : behind > 0
          ? `${dirtyPrefix}远端基线领先 ${behind} 个提交，待同步`
          : `${dirtyPrefix}与上次同步基线一致`;
    return { dirty, ahead, behind, diverged, detail };
  } catch {
    return { dirty, ahead: 0, behind: 0, diverged: false, detail: `${dirtyPrefix}git 状态不可读` };
  }
}
