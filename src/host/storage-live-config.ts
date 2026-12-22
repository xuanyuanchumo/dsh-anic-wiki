/**
 * 存储运行期热配置解析：把实时配置规范化为可比较快照，并计算需重载插件后生效的结构性字段。
 * 职责：区分可热生效项（远端/提交策略/重试）与结构性项（模式/根路径/分支/知识包），避免静默换根。
 * 边界：纯函数/轻量状态；不读写文件系统；不执行 git/网络；不保存凭据。
 * 失败模式：实时读取失败回退上一份有效配置；非法字段经 normalizeStorageConfig 降级。
 * 质量属性：FR-51、FR-52、REL-05、SEC-02、COMPAT-02。
 */
import type { AnicWikiStorageConfig } from "../shared/storage-config";
import { normalizeStorageConfig } from "../shared/storage-config";
import { canonicalJson } from "../core/hash";

/** 规范化实时存储配置；getter 缺失或抛错时沿用 fallback。 */
export function resolveLiveStorage(
  getLive: (() => AnicWikiStorageConfig) | undefined,
  fallback: AnicWikiStorageConfig,
): AnicWikiStorageConfig {
  if (!getLive) return fallback;
  try {
    const raw = getLive();
    const degraded: string[] = [];
    return normalizeStorageConfig(raw, degraded);
  } catch {
    return fallback;
  }
}

/**
 * 对比启动时请求的配置与当前期望配置，返回需重载后生效的结构性字段路径。
 * 仅返回影响布局/初始化/知识包导入的字段；远端 URL/同步时机/重试/提交策略可热生效，不在此列。
 */
export function diffStorageRestartFields(
  bootRequested: AnicWikiStorageConfig,
  live: AnicWikiStorageConfig,
): string[] {
  const fields: string[] = [];
  if (bootRequested.mode !== live.mode) fields.push("storage.mode");
  if (bootRequested.snapshotPolicy !== live.snapshotPolicy) {
    fields.push("storage.snapshotPolicy");
  }
  if ((bootRequested.dataRoot ?? "") !== (live.dataRoot ?? "")) fields.push("storage.dataRoot");
  if ((bootRequested.derivedDir ?? "") !== (live.derivedDir ?? "")) {
    fields.push("storage.derivedDir");
  }
  if (bootRequested.mode === "git" || live.mode === "git") {
    if ((bootRequested.git.localDir ?? "") !== (live.git.localDir ?? "")) {
      fields.push("storage.git.localDir");
    }
    if (bootRequested.git.branch !== live.git.branch) fields.push("storage.git.branch");
    if (bootRequested.git.autoInit !== live.git.autoInit) fields.push("storage.git.autoInit");
  }
  if (canonicalJson(bootRequested.packs) !== canonicalJson(live.packs)) {
    fields.push("storage.packs");
  }
  return fields;
}
