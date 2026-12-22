/**
 * 存储运行期纯辅助：非法布局 fallback 配置与默认 DSH 主目录解析。
 * 边界：无副作用；不访问文件系统；供 storage-runtime 与测试复用。
 */
import os from "node:os";
import path from "node:path";
import type { AnicWikiStorageConfig } from "../shared/storage-config";
import { DEFAULT_STORAGE_CONFIG } from "../shared/storage-config";

export function fallbackLocal(
  env: NodeJS.ProcessEnv,
  cwd: string,
  storage: AnicWikiStorageConfig,
  keepDataRoot: boolean,
): AnicWikiStorageConfig {
  return {
    ...DEFAULT_STORAGE_CONFIG,
    ...(keepDataRoot && storage.dataRoot ? { dataRoot: storage.dataRoot } : {}),
    snapshotPolicy: storage.snapshotPolicy,
    packs: storage.packs,
  };
}

export function defaultDshHome(env: NodeJS.ProcessEnv): string {
  return env.DSH_HOME && env.DSH_HOME.trim() !== ""
    ? path.resolve(env.DSH_HOME)
    : path.join(os.homedir(), ".dsh");
}
