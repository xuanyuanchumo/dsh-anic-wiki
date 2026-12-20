/**
 * 文档结构锚点（PDF 页 / DOCX 段）：把提取文本转换为可被结构感知切块识别 Markdown 锚点。
 * 职责：PDF 换页符 → `## Page N` 标题；DOCX 段落 → `¶N` 前缀（标题行保留 Markdown 标题）。
 * 边界：纯函数；不修改已有行内文本（仅去首尾空白与统一换行）；不生成空页/空段锚点。
 * 失败模式：空输入返回空串；不可解析内容按普通段落处理，不抛异常。
 * 质量属性：FR-01、UP-01、REL-04。
 */

/** 将 pdftotext 输出中的换页符转为 `## Page N` 标题，保持页号连续（空页跳过但页号递增）。 */
export function applyPdfPageAnchors(raw: string): string {
  if (!raw) return "";
  const pages = raw.split("\f");
  const blocks: string[] = [];
  for (let i = 0; i < pages.length; i += 1) {
    const body = (pages[i] ?? "").replace(/\r\n?/g, "\n").trim();
    if (!body) continue;
    blocks.push(`## Page ${i + 1}\n\n${body}`);
  }
  return blocks.join("\n\n");
}

/** 为 DOCX 提取文本添加段落锚点：每个非空段落编号 `¶N`，Markdown 标题行不重复加前缀但计入段号。 */
export function applyDocxParagraphAnchors(text: string): string {
  if (!text) return "";
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: string[] = [];
  let paragraphNo = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    paragraphNo += 1;
    if (/^#{1,6}\s+/.test(line)) blocks.push(line);
    else blocks.push(`¶${paragraphNo} ${line}`);
  }
  return blocks.join("\n\n");
}
