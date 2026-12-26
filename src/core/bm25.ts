/**
 * 词频、BM25 变体与分数归一化（数学模型 §5）。
 * 职责：非重叠出现计数、LIKE 回退分、内存倒排 BM25F 分、x/(1+x) 归一化。
 * 边界：纯函数；输入需已小写化（调用方负责）。
 * 失败模式：空词项/空文本返回 0 或空数组，不抛错。
 * 质量属性：UP-02、UP-04、REL-04。
 */
export { estimateTokens } from "./hash";

/** 非重叠出现次数（受限上限避免长文本开销失控）。 */
export function countOccurrences(haystack: string, needle: string, cap = 64): number {
  if (!needle) return 0;
  let count = 0;
  let from = 0;
  while (count < cap) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    count += 1;
    from = idx + needle.length;
  }
  return count;
}

export function normalizeScore(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  return Math.round((x / (1 + x)) * 1e6) / 1e6;
}

/** 词法检索 top-K 上限：倒排/FTS 主路径 100、LIKE 回退 50（SQLite 与内存索引同契约）。 */
export const SEARCH_TOP_K_LIMIT = 100;
export const LIKE_FALLBACK_TOP_K_LIMIT = 50;

/** 词法检索 top-K 归一：非数字/非有限/非正数一律 0（返回空），正数向下取整并封顶。 */
export function normalizeSearchTopK(raw: number, cap: number): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(Math.floor(raw), cap));
}

/** LIKE 回退：sum(3h+b)/|terms|。 */
export function likeScore(headingLower: string, contentLower: string, terms: string[]): number {
  if (terms.length === 0) return 0;
  let total = 0;
  for (const t of terms) {
    total += 3 * countOccurrences(headingLower, t) + countOccurrences(contentLower, t);
  }
  return total / terms.length;
}

/** 内存倒排 BM25F（heading 权重 3，content 权重 1，k1=1.2，b=0.75）。 */
export function bm25fScore(input: {
  tfHeading: number;
  tfContent: number;
  length: number;
  avgLength: number;
  docCount: number;
  docFreq: number;
}): number {
  const wHeading = 3;
  const wContent = 1;
  const k1 = 1.2;
  const b = 0.75;
  const tfWeighted =
    (wHeading * input.tfHeading + wContent * input.tfContent) / (wHeading + wContent);
  if (tfWeighted <= 0) return 0;
  const avg = input.avgLength > 0 ? input.avgLength : 1;
  const norm = 1 - b + (b * input.length) / avg;
  const idf = Math.log(1 + (input.docCount - input.docFreq + 0.5) / (input.docFreq + 0.5));
  return (idf * (tfWeighted * (k1 + 1))) / (tfWeighted + k1 * norm);
}
