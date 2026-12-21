/**
 * systemPrompt.context 慢快照段挂载：存在时注册并返回 disposer，缺失或异常 fail-soft。
 * 边界：只读写快照回调文本；不持有业务状态；不抛异常。
 * 质量属性：FR-06、COMPAT-02、REL-05。
 */
import { getService, type HostLogger } from "./ctx-get";

export function mountSystemPromptContext(
  ctx: unknown,
  text: () => string,
  logger?: HostLogger,
): (() => void) | undefined {
  const systemPrompt = getService(ctx, "systemPrompt");
  if (!systemPrompt || typeof systemPrompt.context !== "function") return undefined;
  try {
    const d = systemPrompt.context({ name: "anic-wiki-kb-digest", order: 95, text });
    return typeof d === "function" ? (d as () => void) : undefined;
  } catch (err) {
    logger?.warn?.(
      `anic-wiki: systemPrompt.context 注册失败：${err instanceof Error ? err.message : String(err)}`,
    );
    return undefined;
  }
}
