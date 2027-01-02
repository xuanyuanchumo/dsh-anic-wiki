/**
 * Wiki 内链 [[pageId]] / [[pageId|别名]] 的共享解析规则（v0.15.0，FR-86）。
 * 职责：客户端安全渲染与服务端反向链接提取共用同一 pageId 白名单/别名上限，避免双份正则漂移。
 * 边界：纯函数、无 DOM/Node 依赖；不解析 Markdown 其它语法、不访问存储。
 * 失败模式：非法/超长目标返回 null 或忽略，保持纯文本展示。
 * 质量属性：FR-86、SEC-03、MNT-01。
 */
export const WIKI_LINK_PAGE_ID_RE = /^[a-z0-9][a-z0-9\-_]{0,63}$/;
export const WIKI_LINK_LABEL_MAX_CHARS = 80;

/** 与 renderInline 组合使用的内链 token 源（不含两侧捕获组以外的子模式）。 */
export const WIKI_LINK_TOKEN_SOURCE =
  "\\[\\[([a-z0-9][a-z0-9\\-_]{0,63})(?:\\|([^\\]\\r\\n]{0,80}))?\\]\\]";

/** 非捕获组合源：供 MarkdownLite 与其它词法扫描拼入组合正则而不改变外部捕获组编号。 */
export const WIKI_LINK_INLINE_SOURCE =
  "\\[\\[[a-z0-9][a-z0-9\\-_]{0,63}(?:\\|[^\\]\\r\\n]{1,80})?\\]\\]";

const WIKI_LINK_EXACT_RE = new RegExp(`^${WIKI_LINK_TOKEN_SOURCE}$`);
const WIKI_LINK_GLOBAL_RE = new RegExp(
  `\\[\\[([a-z0-9][a-z0-9\\-_]{0,63})(?:\\|([^\\]\\r\\n]{0,80}))?\\]\\]`,
  "g",
);

export interface WikiLinkMatch {
  pageId: string;
  /** 展示文案（别名清理空白后；缺省回退 pageId）。 */
  label: string;
}

/** 解析完整内链 token；非法目标/超长别名返回 null（调用方按纯文本处理）。 */
export function parseWikiLinkToken(token: string): WikiLinkMatch | null {
  const match = WIKI_LINK_EXACT_RE.exec(token);
  if (!match?.[1]) return null;
  const alias = (match[2] ?? "").replace(/\s+/g, " ").trim();
  const label = Array.from(alias).slice(0, WIKI_LINK_LABEL_MAX_CHARS).join("") || match[1];
  return { pageId: match[1], label };
}

/** 移除围栏代码块与行内代码，避免把代码示例里的 [[...]] 误判为真实知识链接。 */
function stripCodeSegments(markdown: string): string {
  return markdown
    .replace(/\r\n?/g, "\n")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ");
}

/** 提取正文中全部内链目标（按出现顺序去重），用于反向链接索引。 */
export function extractWikiLinkPageIds(markdown: string): string[] {
  if (!markdown) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  const text = stripCodeSegments(markdown);
  WIKI_LINK_GLOBAL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = WIKI_LINK_GLOBAL_RE.exec(text)) !== null) {
    const pageId = match[1];
    if (!pageId || seen.has(pageId)) continue;
    seen.add(pageId);
    ids.push(pageId);
  }
  return ids;
}
