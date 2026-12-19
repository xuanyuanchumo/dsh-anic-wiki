/**
 * 启发式意图路由（数学模型 §7）。
 * 职责：6 维特征线性打分、分段判定、量化特征哈希。
 * 边界：纯函数；不使用 LLM；不哈希原始消息。
 * 失败模式：空查询→none；权重表可调但不改变算法核。
 * 质量属性：FR-06、SEC-03、REL-04。
 */
import { canonicalJson, sha256Hex } from "./hash";
import { normalizeQuery } from "./tokenize";

export type IntentRoute = "evidence" | "wiki" | "both" | "none";

export interface IntentFeatures {
  citation: number;
  accumulation: number;
  question: number;
  evidenceHitRate: number;
  wikiHitRate: number;
  longQuery: number;
}

export interface IntentResult {
  route: IntentRoute;
  evidenceScore: number;
  wikiScore: number;
  features: IntentFeatures;
  featuresHash: string;
}

export const INTENT_WEIGHTS = {
  evidence: [1.6, 0.2, 0.5, 0.4, 0.0, 0.2],
  wiki: [0.2, 1.6, 0.7, 0.0, 0.4, 0.2],
} as const;

export const INTENT_THRESHOLD = 1.0;

const CITATION = /原文|出处|引用|哪一页|第几行|哪份文档|定义|参数|数值|引用自|quote|source/i;
const ACCUMULATION = /之前|结论|总结|沉淀|记得|决定|方案|设计|对比|历史|以前的|decided|summary/i;
const QUESTION = /怎么|为什么|是什么|如何|是否|什么|how|why|what/i;
const STOP = /跳过检索|不要查|不用查|别查|不检索|别记|skip retrieval/i;

function quantize(n: number): number {
  return Math.round(Math.max(0, Math.min(1, n)) * 100) / 100;
}

export function extractFeatures(
  query: string,
  recent: { evidenceHitRate?: number; wikiHitRate?: number } = {},
): IntentFeatures {
  const { normalized, codePointLen } = normalizeQuery(query);
  const q = normalized.toLowerCase();
  return {
    citation: CITATION.test(q) ? 1 : 0,
    accumulation: ACCUMULATION.test(q) ? 1 : 0,
    question: QUESTION.test(q) ? 1 : 0,
    evidenceHitRate: quantize(recent.evidenceHitRate ?? 0),
    wikiHitRate: quantize(recent.wikiHitRate ?? 0),
    longQuery: codePointLen >= 20 ? 1 : 0,
  };
}

export function featuresHash(features: IntentFeatures): string {
  const quantized: Record<string, number> = {};
  for (const key of Object.keys(features).sort()) {
    const v = features[key as keyof IntentFeatures];
    quantized[key] = Math.round(v * 100) / 100;
  }
  return sha256Hex(canonicalJson(quantized)).slice(0, 16);
}

export function scoreIntent(
  query: string,
  recent: { evidenceHitRate?: number; wikiHitRate?: number } = {},
): IntentResult {
  const features = extractFeatures(query, recent);
  const vector = [
    features.citation,
    features.accumulation,
    features.question,
    features.evidenceHitRate,
    features.wikiHitRate,
    features.longQuery,
  ];
  const evidenceScore =
    Math.round(vector.reduce((a, v, i) => a + v * INTENT_WEIGHTS.evidence[i]!, 0) * 100) / 100;
  const wikiScore =
    Math.round(vector.reduce((a, v, i) => a + v * INTENT_WEIGHTS.wiki[i]!, 0) * 100) / 100;
  const normalized = normalizeQuery(query).normalized;
  let route: IntentRoute;
  if (normalized === "" || STOP.test(normalized)) route = "none";
  else if (evidenceScore >= INTENT_THRESHOLD && wikiScore >= INTENT_THRESHOLD) route = "both";
  else if (wikiScore >= INTENT_THRESHOLD && wikiScore > evidenceScore) route = "wiki";
  else if (evidenceScore >= INTENT_THRESHOLD) route = "evidence";
  else route = "both";
  return { route, evidenceScore, wikiScore, features, featuresHash: featuresHash(features) };
}
