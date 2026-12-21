/**
 * 运行期存储体检组装：把 git 状态与只读工作区探测降级合并为 HealthOverviewDto.storage。
 * 职责：仓库状态探测失败不阻断快照/知识包体检；不 fetch、不写仓库。
 * 边界：只输出受控计数与裁剪说明，不含绝对路径。
 * 质量属性：FR-49、REL-05、SEC-03。
 */
import { probeGitWorktree } from "../adapters/git-health";
import type { StorageHealthDto } from "../shared/storage-dto";
import type { SnapshotPolicy, StorageMode } from "../shared/storage-config";
import type { FileGuard } from "../stores/file-guard";
import type { PackStatus } from "./pack-loader";
import { probeStorageHealth } from "./storage-health";
import type { RuntimePaths } from "./storage-paths";

export interface GitHealthStatusInput {
  initialized: boolean;
  readOnly: boolean;
  branch: string | null;
  remoteEnabled: boolean;
}

export async function buildStorageHealth(input: {
  paths: RuntimePaths;
  guard: FileGuard;
  mode: StorageMode;
  snapshotPolicy: SnapshotPolicy;
  packs: readonly PackStatus[];
  gitStatus?: GitHealthStatusInput;
}): Promise<StorageHealthDto> {
  let repo: StorageHealthDto["repo"] = null;
  if (input.gitStatus) {
    const status = input.gitStatus;
    const worktree = await probeGitWorktree({
      root: input.paths.knowledgeRoot,
      branch: status.branch,
      remoteEnabled: status.remoteEnabled,
    });
    repo = {
      initialized: status.initialized,
      readOnly: status.readOnly,
      remoteEnabled: status.remoteEnabled,
      branch: status.branch,
      dirty: worktree.dirty,
      ahead: worktree.ahead,
      behind: worktree.behind,
      diverged: worktree.diverged,
      detail: status.readOnly ? `只读降级；${worktree.detail}` : worktree.detail,
    };
  }
  return probeStorageHealth({
    paths: input.paths,
    guard: input.guard,
    mode: input.mode,
    snapshotPolicy: input.snapshotPolicy,
    packs: input.packs,
    ...(repo ? { repo } : {}),
  });
}
