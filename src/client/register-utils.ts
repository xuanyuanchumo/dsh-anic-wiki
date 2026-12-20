/**
 * 客户端槽位注册辅助：告警、错误文本、disposer 捕获与安全批量释放。
 * 边界：不访问 DOM/存储；所有宿主异常均被吞掉并降级，不抛出。
 * 质量属性：REL-05、MNT-01。
 */
import type { ClientPluginContext } from "./types";

export type MaybeDisposer = (() => void) | null | undefined;

export function warn(ctx: ClientPluginContext, message: string): void {
  try {
    ctx.logger?.warn?.(message);
  } catch {
    /* 日志失败不影响 UI 降级 */
  }
}

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export function captureDisposer(value: unknown): MaybeDisposer {
  return typeof value === "function" ? (value as () => void) : undefined;
}

/** 按传入顺序释放 disposer：单个失败不阻断其余清理，忽略重复清理。 */
export function disposeAll(list: MaybeDisposer[]): void {
  for (const d of list) {
    if (!d) continue;
    try {
      d();
    } catch {
      /* 忽略重复清理 */
    }
  }
}
