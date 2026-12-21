/**
 * 导入协作取消辅助：把中止信号统一映射为可重试 AW_DEGRADED，并提供带信号的只读读取。
 * 边界：只处理文件读取与信号检查；不访问宿主、不写索引。
 * 失败模式：信号已中止抛出 DomainError；其他 IO 错误原样抛回调用方。
 * 质量属性：FR-38、REL-05、SEC-02。
 */
import { promises as fs } from "node:fs";
import { DomainError } from "../contracts/errors";

function cancelled(label: string): DomainError {
  return new DomainError(
    "AW_DEGRADED",
    `${label}已取消：宿主中止信号或插件正在卸载/热重载`,
    "重试操作；如插件正在热重载请等待加载完成后重试",
  );
}

/** 信号已中止时抛出 AW_DEGRADED；否则无操作。 */
export function assertImportActive(signal: AbortSignal | undefined, label = "导入"): void {
  if (signal?.aborted) throw cancelled(label);
}

/** 在读取前后协作检查取消信号；AbortError 转为 AW_DEGRADED，其余 IO 错误原样抛出。 */
export async function readImportFile(
  realPath: string,
  signal: AbortSignal | undefined,
): Promise<Uint8Array> {
  assertImportActive(signal, "导入");
  try {
    return await fs.readFile(realPath, signal ? { signal } : undefined);
  } catch (err) {
    if (signal?.aborted || (err as { name?: string })?.name === "AbortError") {
      throw cancelled("导入读取");
    }
    throw err;
  }
}
