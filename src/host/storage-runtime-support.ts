/**
 * 存储运行期纯辅助：非法布局 fallback 配置与默认 DSH 主目录解析。
 * 边界：无副作用；不访问文件系统；供 storage-runtime 与测试复用。
 */
import os from "node:os";
import path from "node:path";
import type { AnicWikiStorageConfig } from "../shared/storage-config";
import { DEFAULT_STORAGE_CONFIG } from "../shared/storage-config";
import type { GitSyncResult } from "../adapters/git-repo";
import type { ActivityEvent } from "../contracts/events";

/**
 * 回退本地布局的配置：保留数据根（可选）、快照策略与知识包；不保留 git 专用字段。
 * `keepDerivedDir` 仅用于 git 初始化失败但布局原本合法的回退场景；非法布局回退必须丢弃 derivedDir，
 * 避免把派生库写回已被判定非法的知识根目录或不可用路径。
 */
export function fallbackLocal(
  env: NodeJS.ProcessEnv,
  cwd: string,
  storage: AnicWikiStorageConfig,
  keepDataRoot: boolean,
  keepDerivedDir = false,
): AnicWikiStorageConfig {
  return {
    ...DEFAULT_STORAGE_CONFIG,
    ...(keepDataRoot && storage.dataRoot ? { dataRoot: storage.dataRoot } : {}),
    ...(keepDerivedDir && storage.derivedDir ? { derivedDir: storage.derivedDir } : {}),
    snapshotPolicy: storage.snapshotPolicy,
    packs: storage.packs,
  };
}

export function defaultDshHome(env: NodeJS.ProcessEnv): string {
  return env.DSH_HOME && env.DSH_HOME.trim() !== ""
    ? path.resolve(env.DSH_HOME)
    : path.join(os.homedir(), ".dsh");
}

/** 把一次 git 同步结果映射为动态降级标志，并在降级/冲突/受阻时发出观测事件。 */
export function applySyncOutcome(
  result: GitSyncResult,
  setDynamic: (key: string, on: boolean) => void,
  emit: (event: ActivityEvent) => void,
  now: () => Date,
): void {
  setDynamic(
    "sync_conflict",
    result.code === "AW_STORAGE_SYNC_CONFLICT" || result.status === "conflict",
  );
  setDynamic("sync_auth", result.reason === "auth");
  setDynamic("sync_network", result.code === "AW_STORAGE_SYNC_NETWORK");
  setDynamic("storage_repo_conflict", result.code === "AW_STORAGE_REPO_CONFLICT");
  if (result.status === "degraded" || result.status === "conflict" || result.status === "blocked") {
    emit({
      ts: now().toISOString(),
      type: "degrade",
      scope: "storage_sync",
      reason: result.reason ?? result.status,
      code: result.code ?? "AW_DEGRADED",
    });
  }
}
