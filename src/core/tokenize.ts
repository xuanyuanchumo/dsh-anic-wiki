/**
 * 查询规范化、词项切分与内存倒排键（数学模型 §5.1）。
 * 职责：NFKC、小写、去重保序、CJK bigram 键、LIKE 转义。
 * 边界：纯函数，零依赖；不做任何数据库/宿主调用。
 * 失败模式：空输入返回空规范化/空词项，不抛错。
 * 质量属性：UP-02、REL-04、SEC-06。
 */
import { MAX_QUERY_CHARS } from "../contracts/constants";

export interface NormalizedQuery {
  raw: string;
  normalized: string;
  codePointLen: number;
}

const SEPARATOR = /[^\p{L}\p{N}_]+/u;
const CJK = /[\u3400-\u9fff\uf900-\ufaff]/u;

export function normalizeQuery(raw: string): NormalizedQuery {
  const nfkc = (raw ?? "").normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
  const normalized = Array.from(nfkc).slice(0, MAX_QUERY_CHARS).join("");
  return { raw: raw ?? "", normalized, codePointLen: Array.from(normalized).length };
}

/** 去重保序的词项（不含纯标点）。 */
export function queryTerms(normalized: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of normalized.toLowerCase().split(SEPARATOR)) {
    const t = part.trim();
    if (t.length >= 1 && !seen.has(t)) {
      seen.add(t);
      out.push(t);
    }
  }
  return out;
}

/** 为内存倒排生成键：CJK 词取 bigram（单字保留），ASCII 取整词。 */
export function indexKeys(term: string): string[] {
  if (!CJK.test(term)) return [term.toLowerCase()];
  const chars = Array.from(term);
  if (chars.length === 1) return [chars[0]!];
  const keys: string[] = [];
  for (let i = 0; i < chars.length - 1; i += 1) keys.push(`${chars[i]}${chars[i + 1]}`);
  return Array.from(new Set(keys));
}

/** 查询到 FTS5 MATCH 的短语串：每个词项独立加引号并转义内部双引号。 */
export function escapeFts5Phrase(term: string): string {
  return `"${term.replaceAll('"', '""')}"`;
}

/** 转义 LIKE 模式中的 % _ \\，配合 ESCAPE '\\' 使用。 */
export function escapeLike(term: string): string {
  return term.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

export function shouldUseFts5(codePointLen: number): boolean {
  return codePointLen >= 3;
}
