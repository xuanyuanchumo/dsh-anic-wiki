/**
 * 网页 HTML→文本确定性转换：标题提取、脚本/样式剔除、块级标签换行、实体解码与空白压缩。
 * 边界：纯函数，不发起网络请求、不访问文件。
 * 质量属性：FR-23、SEC-02、REL-05、MNT-01。
 */

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    const lower = body.toLowerCase();
    if (lower === "nbsp") return " ";
    if (lower === "amp") return "&";
    if (lower === "lt") return "<";
    if (lower === "gt") return ">";
    if (lower === "quot") return '"';
    if (lower === "apos") return "'";
    if (lower.startsWith("#x")) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    }
    if (lower.startsWith("#")) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    }
    return whole;
  });
}

/** 确定性 HTML→文本：取 <title>，去 script/style 等，块级标签转行，解常见实体，压缩空白。 */
export function htmlToText(html: string): { title?: string; text: string } {
  const rawTitle = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "";
  const title =
    decodeEntities(rawTitle.replace(/<[^>]*>/g, " "))
      .replace(/\s+/g, " ")
      .trim() || undefined;
  let body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<script\b[^>]*>[\s\S]*?(?:<\/script>|$)/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?(?:<\/style>|$)/gi, " ")
    .replace(/<noscript\b[^>]*>[\s\S]*?(?:<\/noscript>|$)/gi, " ")
    .replace(/<template\b[^>]*>[\s\S]*?(?:<\/template>|$)/gi, " ")
    .replace(/<svg\b[^>]*>[\s\S]*?(?:<\/svg>|$)/gi, " ")
    .replace(/<head\b[^>]*>[\s\S]*?(?:<\/head>|$)/gi, " ");
  body = body
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(
      /<\/(?:p|div|li|tr|h[1-6]|section|article|header|footer|blockquote|pre|table|ul|ol)>/gi,
      "\n",
    )
    .replace(/<[^>]+>/g, " ");
  body = decodeEntities(body)
    .replace(/[ \t\f\v]+/g, " ")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return title ? { title, text: body } : { text: body };
}
