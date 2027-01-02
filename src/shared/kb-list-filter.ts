/**
 * 知识库页面/文档清单统一关键词过滤（v0.15.0，FR-87）。
 * 职责：Host 路由校验、用例过滤与客户端输入上限/归一共用同一规则；多关键词按空白分词后 AND 匹配。
 * 边界：纯函数、仅内存字符串；不触碰索引、不改变分类计数/流转汇总。
 * 失败模式：空关键词视为不过滤；超长由 normalize 截断到码点上限并由路由先拒绝。
 * 质量属性：FR-87、SEC-06、MNT-01。
 */
export const KB_LIST_QUERY_MAX_CHARS = 120;

/** 归一关键词：去首尾空白、压缩内部空白、按码点截断到上限；非字符串返回空串。 */
export function normalizeKbListKeyword(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const compact = raw.replace(/\s+/g, " ").trim();
  return Array.from(compact).slice(0, KB_LIST_QUERY_MAX_CHARS).join("").trim();
}

/** 在若干可展示字段中做大小写不敏感的多词 AND 子串匹配；空关键词恒真。 */
export function matchesKbListKeyword(
  parts: ReadonlyArray<string | number | null | undefined>,
  keyword: string,
): boolean {
  const query = normalizeKbListKeyword(keyword).toLowerCase();
  if (!query) return true;
  const haystack = parts
    .filter((part) => part !== null && part !== undefined)
    .map((part) => String(part))
    .join(" ")
    .toLowerCase();
  return query.split(" ").every((token) => token.length === 0 || haystack.includes(token));
}
