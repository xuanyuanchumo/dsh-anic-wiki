/**
 * 同步后索引对账判定：仅当本轮确实从远端拉取（pulled）时触发重建。
 * 职责：把 GitSyncResult 与重建动作解耦，便于单测验证分支与异常上抛。
 * 边界：不自行吞错；调用方负责降级标记与告警。
 * 质量属性：FR-60、MNT-01、EXT-03。
 */
import type { GitSyncResult } from "../adapters/git-sync";

export async function reconcileAfterSync(
  result: Pick<GitSyncResult, "status">,
  rebuild: () => Promise<unknown>,
): Promise<boolean> {
  if (result.status !== "pulled") return false;
  await rebuild();
  return true;
}
