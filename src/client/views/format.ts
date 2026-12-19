/**
 * 工作台展示工具：关键词高亮分段、枚举中文标签、剪贴板复制。
 * 边界：纯函数 + 标准浏览器 API；不访问存储、不发起网络请求。
 * 质量属性：FR-28、MNT-01、SEC-06。
 */

export interface HighlightPart {
  text: string;
  hit: boolean;
}

/** 将文本按查询词（空白分隔，去重，不区分大小写）切分为可渲染片段；最多 8 个词。 */
export function highlightParts(text: string, query: string): HighlightPart[] {
  if (!text) return [];
  const terms = Array.from(
    new Set(
      query
        .split(/\s+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0),
    ),
  )
    .slice(0, 8)
    .sort((a, b) => b.length - a.length);
  if (terms.length === 0) return [{ text, hit: false }];
  const escaped = terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const re = new RegExp(escaped.join("|"), "gi");
  const parts: HighlightPart[] = [];
  let last = 0;
  for (const match of text.matchAll(re)) {
    const index = match.index ?? 0;
    const value = match[0];
    if (!value) continue;
    if (index > last) parts.push({ text: text.slice(last, index), hit: false });
    parts.push({ text: value, hit: true });
    last = index + value.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), hit: false });
  return parts.length > 0 ? parts : [{ text, hit: false }];
}

export const ROUTE_LABELS: Record<string, string> = {
  evidence: "证据",
  wiki: "Wiki",
  both: "证据 + Wiki",
  none: "无召回",
};

export const PROPOSAL_STATUS_LABELS: Record<string, string> = {
  pending: "待审",
  committed: "已提交",
  denied: "已拒绝",
  expired: "已过期",
};

export const PROPOSAL_KIND_LABELS: Record<string, string> = {
  chronicle: "编年史",
  page: "页面",
  repair: "修复",
};

export function labelOf(map: Record<string, string>, value: string): string {
  return map[value] ?? value;
}

/** 复制文本到剪贴板；无 Clipboard API 或被拒绝时返回 false（不抛错）。 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    const clip = typeof navigator !== "undefined" ? navigator.clipboard : undefined;
    if (clip && typeof clip.writeText === "function") {
      await clip.writeText(text);
      return true;
    }
  } catch {
    /* 安全上下文缺失或用户拒绝 */
  }
  return false;
}
