/**
 * 页面结构化关键词评分（数学模型 §6.1，BM25F 字段加权）。
 * 职责：title/alias/tag/summary/body 五字段加权打分与语料统计。
 * 边界：纯函数；页面字段已由调用方提取；输入需小写化（本模块内部处理）。
 * 失败模式：空查询/空页面返回 0；除零由 max(avgLen,1) 防护。
 * 质量属性：UP-04、UP-07、REL-04。
 */
import { PAGE_FIELD_WEIGHTS } from "../contracts/constants";
import { countOccurrences, normalizeScore } from "./bm25";

export interface PageFields {
  pageId: string;
  title: string;
  aliases: string[];
  tags: string[];
  summary: string;
  body: string;
}

export interface CorpusStats {
  pageCount: number;
  avgLen: { title: number; alias: number; tag: number; summary: number; body: number };
  docFreq: Record<string, number>;
}

const K1 = 1.2;
const B: Record<"title" | "alias" | "tag" | "summary" | "body", number> = {
  title: 0.5,
  alias: 0,
  tag: 0,
  summary: 0.5,
  body: 0.75,
};

function lowerFields(
  page: PageFields,
): Record<"title" | "alias" | "tag" | "summary" | "body", string> {
  return {
    title: `${page.title} ${page.pageId}`.toLowerCase(),
    alias: page.aliases.join(" \u0001 ").toLowerCase(),
    tag: page.tags.join(" \u0001 ").toLowerCase(),
    summary: page.summary.toLowerCase(),
    body: page.body.toLowerCase(),
  };
}

export function buildCorpusStats(pages: PageFields[], terms: string[]): CorpusStats {
  const totals = { title: 0, alias: 0, tag: 0, summary: 0, body: 0 };
  const docFreq: Record<string, number> = {};
  for (const t of terms) docFreq[t] = 0;
  for (const page of pages) {
    const f = lowerFields(page);
    totals.title += f.title.length;
    totals.alias += f.alias.length;
    totals.tag += f.tag.length;
    totals.summary += f.summary.length;
    totals.body += f.body.length;
    for (const t of terms) {
      if (Object.values(f).some((text) => text.includes(t))) docFreq[t] = (docFreq[t] ?? 0) + 1;
    }
  }
  const n = Math.max(1, pages.length);
  return {
    pageCount: pages.length,
    avgLen: {
      title: totals.title / n,
      alias: totals.alias / n,
      tag: totals.tag / n,
      summary: totals.summary / n,
      body: totals.body / n,
    },
    docFreq,
  };
}

/** 返回归一化分数 x/(1+x)，并保留 6 位小数。 */
export function keywordScore(page: PageFields, terms: string[], stats: CorpusStats): number {
  if (terms.length === 0) return 0;
  const fields = lowerFields(page);
  let total = 0;
  for (const t of terms) {
    const df = stats.docFreq[t] ?? 0;
    const idf = Math.log(1 + (Math.max(stats.pageCount, 1) - df + 0.5) / (df + 0.5));
    for (const name of ["title", "alias", "tag", "summary", "body"] as const) {
      const tf = countOccurrences(fields[name], t);
      if (tf === 0) continue;
      const len = fields[name].length;
      const avg = stats.avgLen[name] > 0 ? stats.avgLen[name] : 1;
      const denom = tf + K1 * (1 - B[name] + (B[name] * len) / avg);
      const a = (tf * (K1 + 1)) / denom;
      total += idf * PAGE_FIELD_WEIGHTS[name] * a;
    }
  }
  return normalizeScore(Math.min(total, 1e6));
}
