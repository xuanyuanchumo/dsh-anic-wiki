/**
 * Vault 受管索引区块拼装（v0.14.0 从 vault-fs-store 拆分）。
 * 职责：渲染页面索引行并在不改动手工内容的前提下合并受管标记区块。
 * 边界：纯函数，不读写文件。
 */
import type { PageRecord } from "../contracts/ports";
import { sanitizeInlineText } from "../core/sanitize";
import { isGeneratedLegacyIndex } from "./vault-page-format";

export const INDEX_START = "<!-- anic-wiki:index:start -->";
export const INDEX_END = "<!-- anic-wiki:index:end -->";

export function renderIndexLines(pages: PageRecord[]): string[] {
  return pages.map((p) => {
    const title = sanitizeInlineText(p.title, 120) || p.pageId;
    return `- [[${p.pageId}]] ${title} (${p.type})`;
  });
}

export function mergeIndexMarkdown(existing: string | undefined, lines: string[]): string {
  const managed = [INDEX_START, "## Anic Wiki Index", "", ...lines, "", INDEX_END].join("\n");
  if (existing === undefined || existing.trim() === "") {
    return ["# Anic Wiki Index", "", ...lines, ""].join("\n");
  }
  const start = existing.indexOf(INDEX_START);
  const end = existing.indexOf(INDEX_END);
  if (start !== -1 && end > start) {
    return `${existing.slice(0, start)}${managed}${existing.slice(end + INDEX_END.length)}`;
  }
  if (isGeneratedLegacyIndex(existing)) {
    return ["# Anic Wiki Index", "", ...lines, ""].join("\n");
  }
  const sep = existing.endsWith("\n") ? "\n" : "\n\n";
  return `${existing}${sep}${managed}\n`;
}
