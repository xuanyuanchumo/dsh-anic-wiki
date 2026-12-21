/**
 * 宿主入口：仅导出 Loader 四符号 name / inject / Config / apply（DSH 包面纪律）。
 * 职责：apply 调用 createRuntime 并记录激活日志，返回幂等的异步清理函数；失败时回滚已建句柄且不拖垮宿主。
 * 边界：不直接注册工具/路由/事件（在 host/runtime.ts 组装）；不读环境变量（路径解析在 host 层）；无额外便利导出。
 * 失败模式：装配失败或日志异常均释放已建资源，记录 error 后返回 undefined（其余插件继续运行）。
 * 质量属性：FR-38、COMPAT-01/02、REL-05、EXT-03。
 */
import { Config } from "./config";
import { createRuntime, type RuntimeHandle } from "./host/runtime";
import { resolveLogger } from "./host/ctx-get";
import { PLUGIN_NAME, PLUGIN_VERSION } from "./version";

export { Config };
export const name = PLUGIN_NAME;
export const inject = ["tools"];

function safeLog(log: ((message: string) => void) | undefined, message: string): void {
  try {
    log?.(message);
  } catch {
    /* 日志异常不得影响生命周期 */
  }
}

export async function apply(
  ctx: unknown,
  config: unknown = {},
): Promise<(() => Promise<void>) | undefined> {
  const logger = resolveLogger(ctx);
  let handle: RuntimeHandle | undefined;
  try {
    handle = await createRuntime(ctx, config);
    const probe = handle.runtime.probe;
    safeLog(
      logger.info?.bind(logger),
      `anic-wiki ${PLUGIN_VERSION} 已激活：${probe.text}；工具/命令/召回钩子就绪`,
    );
    // Cordis 将 apply 返回值视为 effect：仅接受函数/空值；返回清理函数以便宿主卸载/热重载时释放。
    return () => handle?.dispose() ?? Promise.resolve();
  } catch (err) {
    if (handle) await handle.dispose().catch(() => undefined);
    safeLog(
      logger.error?.bind(logger),
      `anic-wiki 激活失败：${err instanceof Error ? err.message : String(err)}`,
    );
    return undefined;
  }
}
