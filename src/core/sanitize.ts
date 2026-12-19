/**
 * 不可信文本净化（召回注入与日志边界）。
 * 职责：移除控制字符、伪造对话/系统标签、行首角色前缀；压缩空行。
 * 边界：纯函数；不修改正常正文语义；不负责截断预算。
 * 失败模式：非字符串按空串处理。
 * 质量属性：SEC-05、OBS-03、REL-04。
 */
// eslint-disable-next-line no-control-regex -- 有意匹配需要剔除的控制字符
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const FAKE_TAGS =
  /<\/?(?:system-reminder|anic-wiki-recall|im_start|im_end|tool_call|tool_response)[^>]*>|<\|[^|]{0,32}\|>/gi;
const ROLE_LINE = /^(\s*)(system|assistant|user|tool)\s*:/gim;

export function sanitizeUntrusted(text: string): string {
  if (typeof text !== "string") return "";
  return text
    .replace(CONTROL, "")
    .replace(FAKE_TAGS, "[filtered]")
    .replace(ROLE_LINE, "$1$2 :")
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 按 UTF-16 安全截断（不拆代理对），可选追加省略号。 */
export function truncateSafe(text: string, maxChars: number, ellipsis = "…"): string {
  if (maxChars <= 0) return "";
  if (text.length <= maxChars) return text;
  let cut = Math.max(0, maxChars - ellipsis.length);
  if (cut > 0 && cut < text.length) {
    const prev = text.charCodeAt(cut - 1);
    const next = text.charCodeAt(cut);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) cut -= 1;
  }
  return text.slice(0, cut) + ellipsis;
}

/** 截断首尾各 50%（数学模型 §8.1），总长恰为 limit（含 …）。 */
export function truncateHeadTail(text: string, limit: number): string {
  if (text.length <= limit) return text;
  if (limit <= 4) return truncateSafe(text, limit, "");
  const chars = Array.from(text);
  if (chars.length <= limit) return text;
  const headLen = Math.ceil((limit - 1) / 2);
  const tailLen = Math.floor((limit - 1) / 2);
  return `${chars.slice(0, headLen).join("")}…${chars.slice(chars.length - tailLen).join("")}`;
}
