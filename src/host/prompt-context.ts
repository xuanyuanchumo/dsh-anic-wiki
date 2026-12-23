/**
 * systemPrompt.context 慢快照段挂载：存在时注册并返回 disposer，缺失或异常 fail-soft。
 * 边界：只读写快照回调文本；不持有业务状态；不抛异常。
 * 注册名/序号来自 contracts/constants 单一真相源 —— 宿主对同名注册 fail-loud，
 * 双 apply 若用不同名字会静默丢掉提示段，故禁止在此硬编码。
 * 失败模式：缺能力/抛错返回 undefined 并记 warn；调用方据此把 "prompt" 记入 degraded。
 * 质量属性：FR-06、COMPAT-02、REL-05、PROMPT-01。
 */
import { PROMPT_CONTEXT_NAME, PROMPT_CONTEXT_ORDER } from "../contracts/constants";
import { getService, type HostLogger } from "./ctx-get";

export function mountSystemPromptContext(
  ctx: unknown,
  text: () => string,
  logger?: HostLogger,
): (() => void) | undefined {
  const systemPrompt = getService(ctx, "systemPrompt");
  if (!systemPrompt || typeof systemPrompt.context !== "function") return undefined;
  try {
    const d = systemPrompt.context({
      name: PROMPT_CONTEXT_NAME,
      order: PROMPT_CONTEXT_ORDER,
      text,
    });
    return typeof d === "function" ? (d as () => void) : undefined;
  } catch (err) {
    logger?.warn?.(
      `anic-wiki: systemPrompt.context 注册失败（${PROMPT_CONTEXT_NAME}@${PROMPT_CONTEXT_ORDER}）：${err instanceof Error ? err.message : String(err)}`,
    );
    return undefined;
  }
}
