/**
 * 导入完成钩子：portable 策略下落 normalized 证据快照并更新原始指针。
 * 职责：把 SnapshotMeta 写入 raw/<docId>.json，供离线重建索引使用。
 * 边界：快照失败仅标 degraded，不阻断导入；不记录绝对路径。
 * 失败模式：写入异常被吞并记录 warn，索引导入结果不回滚。
 * 质量属性：FR-43、REL-05、OBS-02。
 */
import type { ImportResult } from "../engines/import-service";
import type { FileGuard } from "../stores/file-guard";
import type { HostLogger } from "./ctx-get";
import { buildRawPointer, writeSnapshot, type SnapshotMeta } from "./snapshot-store";
import type { RuntimePaths } from "./storage-paths";

export function createSnapshotImportHook(deps: {
  guard: FileGuard;
  paths: RuntimePaths;
  wiki: { writeRawPointer: (docId: string, meta: Record<string, unknown>) => Promise<void> };
  degraded: string[];
  logger: HostLogger;
  now: () => Date;
}): (info: ImportResult, realPath: string, context: { text: string }) => Promise<void> {
  const { guard, paths, wiki, degraded, logger, now } = deps;
  return async (info, realPath, context) => {
    let snapshot: SnapshotMeta | false = false;
    try {
      const outcome = await writeSnapshot({
        docId: info.docId,
        text: context.text,
        sourceType: info.sourceType,
        policy: paths.snapshotPolicy,
        guard,
        sourcesDir: paths.sourcesDir,
      });
      snapshot = outcome.snapshot;
      if (outcome.warning && !degraded.includes("snapshot")) degraded.push("snapshot");
    } catch (err) {
      if (!degraded.includes("snapshot")) degraded.push("snapshot");
      logger.warn?.(
        `anic-wiki: 证据快照写入失败（不阻断导入）：${err instanceof Error ? err.message : String(err)}`,
      );
    }
    let portablePath: string | undefined;
    if (
      info.sourceType !== "file" &&
      realPath.length > 0 &&
      realPath.length <= 1024 &&
      !/^[A-Za-z]:[\\/]/.test(realPath) &&
      !realPath.startsWith("/") &&
      !realPath.startsWith("\\\\")
    ) {
      portablePath = realPath;
    }
    try {
      await wiki.writeRawPointer(
        info.docId,
        buildRawPointer(info, snapshot, now().toISOString(), portablePath),
      );
    } catch (err) {
      if (!degraded.includes("snapshot")) degraded.push("snapshot");
      logger.warn?.(
        `anic-wiki: 原始指针写入失败（不阻断导入）：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };
}
