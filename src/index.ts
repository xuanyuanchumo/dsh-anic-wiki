/**
 * 宿主入口：导出 name / inject / Config / apply，单行组合运行期装配。
 * 职责：apply 只调用 createRuntime 并记录激活日志，返回 Cordis 兼容的清理函数；异常不把宿主拖垮。
 * 边界：不直接注册工具/路由/事件（在 host/runtime.ts 组装）；不读环境变量（路径解析在 host 层）。
 * 失败模式：装配失败记录 error 日志并返回 undefined（其余插件继续运行）。
 * 质量属性：COMPAT-01/02、REL-05、EXT-03。
 */
import { Config } from "./config";
import { createRuntime, type RuntimeHandle } from "./host/runtime";
import { getService, resolveLogger } from "./host/ctx-get";
import { PLUGIN_NAME, PLUGIN_VERSION } from "./version";

export { Config };
export const name = PLUGIN_NAME;
export const inject = ["tools"];

export async function apply(
  ctx: unknown,
  config: unknown = {},
): Promise<(() => Promise<void>) | undefined> {
  const logger = resolveLogger(ctx);
  try {
    const handle = await createRuntime(ctx, config);
    const probe = handle.runtime.probe;
    logger.info?.(`anic-wiki ${PLUGIN_VERSION} 已激活：${probe.text}；工具/命令/召回钩子就绪`);
    // Cordis 将 apply 返回值视为 effect：仅接受函数/空值；返回清理函数以便宿主卸载时释放。
    return () => handle.dispose();
  } catch (err) {
    logger.error?.(`anic-wiki 激活失败：${err instanceof Error ? err.message : String(err)}`);
    return undefined;
  }
}

export function getRuntime(ctx: unknown): RuntimeHandle | undefined {
  try {
    const holder = getService(ctx, "anic-wiki");
    if (holder && typeof holder === "object" && "runtime" in (holder as object))
      return holder as RuntimeHandle;
  } catch {
    /* ignore */
  }
  return undefined;
}
