/**
 * 提案提交时的来源合并原语（L0 纯函数，FR-91）。
 * 职责：默认并集去重保持旧行为；patch.replaceSources=true 时按给定清单整组替换（支持删除/清空来源）。
 * 边界：不访问存储/时钟；不校验引用语法（生命周期入口负责校验，旧提案保持并集语义）。
 * 质量属性：FR-91、REL-06、MNT-01。
 */
import type { PagePatch, PageRecord } from "../contracts/ports";

export function resolvePatchedSources(
  patch: Pick<PagePatch, "sources" | "replaceSources">,
  current?: Pick<PageRecord, "sources">,
): string[] {
  if (patch.replaceSources === true) return Array.from(new Set(patch.sources));
  return Array.from(new Set([...(current?.sources ?? []), ...patch.sources]));
}
