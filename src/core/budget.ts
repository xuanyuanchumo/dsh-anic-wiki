/**
 * 预算裁决器（数学模型 §4.2，定理 1）。
 * 职责：有效预算 0.95、证据优先、剩余额度让渡 Wiki、不拆半条、确定性排序。
 * 边界：纯函数；token 由调用方传入或按 estimateTokens(text) 计算。
 * 失败模式：too_small/empty 返回空 items 与明确 reason；不抛错。
 * 质量属性：UP-05、PERF-01、PERF-03。
 */
import { DEFAULT_BUDGET } from "../contracts/constants";
import type { IntentRoute } from "./intent-score";
import { estimateTokens } from "./hash";

export interface BudgetCandidate {
  id: string;
  score: number;
  text?: string;
  tokens?: number;
  rank?: number;
  lane?: string;
}

export interface BudgetItem {
  id: string;
  plane: "evidence" | "wiki";
  tokens: number;
  score: number;
  rank: number;
  lane: string;
}

export interface BudgetPlan {
  route: IntentRoute;
  inject: boolean;
  items: BudgetItem[];
  tokens: { evidence: number; wiki: number; total: number };
  droppedIds: string[];
  droppedPlanes: "wiki" | "evidence" | "both" | null;
  reason: string;
}

export interface BudgetConfig {
  max: number;
  evidenceMax: number;
  wikiMax: number;
}

function tokenOf(c: BudgetCandidate): number {
  if (typeof c.tokens === "number" && Number.isFinite(c.tokens))
    return Math.max(0, Math.ceil(c.tokens));
  return estimateTokens(c.text ?? "");
}

function finiteFloor(value: number): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
}

function sortCandidates(list: BudgetCandidate[]): BudgetCandidate[] {
  return [...list].sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function arbitrateBudget(input: {
  route: IntentRoute;
  evidence: BudgetCandidate[];
  wiki: BudgetCandidate[];
  budget?: BudgetConfig;
}): BudgetPlan {
  const budget = input.budget ?? DEFAULT_BUDGET;
  const empty: BudgetPlan = {
    route: input.route,
    inject: false,
    items: [],
    tokens: { evidence: 0, wiki: 0, total: 0 },
    droppedIds: [],
    droppedPlanes: null,
    reason: "empty",
  };
  if (input.route === "none") return empty;
  if (input.evidence.length === 0 && input.wiki.length === 0) return empty;

  const hardMax = finiteFloor(budget.max);
  const effTotal = Math.floor(hardMax * 0.95);
  const effEvidence = Math.floor(finiteFloor(budget.evidenceMax) * 0.95);
  const effWiki = Math.floor(finiteFloor(budget.wikiMax) * 0.95);
  const allowEvidence = input.route === "evidence" || input.route === "both";
  const allowWiki = input.route === "wiki" || input.route === "both";
  const evidenceSorted = allowEvidence ? sortCandidates(input.evidence) : [];
  const wikiSorted = allowWiki ? sortCandidates(input.wiki) : [];
  if (evidenceSorted.length === 0 && wikiSorted.length === 0) return empty;
  // 逐个扫描最小 token，避免对大规模候选做展开（Math.min(...arr)）触发调用栈溢出。
  let minCandidateTokens = Number.POSITIVE_INFINITY;
  for (const c of evidenceSorted) minCandidateTokens = Math.min(minCandidateTokens, tokenOf(c));
  for (const c of wikiSorted) minCandidateTokens = Math.min(minCandidateTokens, tokenOf(c));
  if (effTotal <= 0 || minCandidateTokens > effTotal) {
    return { ...empty, droppedPlanes: "both", reason: "budget:too_small" };
  }

  const items: BudgetItem[] = [];
  const dropped: string[] = [];
  let evidenceTokens = 0;
  let wikiTokens = 0;
  let evDropped = false;
  let wikiDropped = false;

  evidenceSorted.forEach((c, idx) => {
    const tokens = tokenOf(c);
    if (tokens > 0 && evidenceTokens + tokens > effEvidence) {
      evDropped = true;
      dropped.push(`evidence:${c.id}`);
      return;
    }
    if (evidenceTokens + tokens > effTotal) {
      evDropped = true;
      dropped.push(`evidence:${c.id}`);
      return;
    }
    evidenceTokens += tokens;
    items.push({
      id: c.id,
      plane: "evidence",
      tokens,
      score: c.score,
      rank: c.rank ?? idx + 1,
      lane: c.lane ?? "lexical",
    });
  });

  const borrow = Math.max(0, effEvidence - evidenceTokens);
  const wikiCap = Math.min(effWiki + borrow, effTotal - evidenceTokens);
  wikiSorted.forEach((c, idx) => {
    const tokens = tokenOf(c);
    if (tokens > 0 && wikiTokens + tokens > wikiCap) {
      wikiDropped = true;
      dropped.push(`wiki:${c.id}`);
      return;
    }
    wikiTokens += tokens;
    items.push({
      id: c.id,
      plane: "wiki",
      tokens,
      score: c.score,
      rank: c.rank ?? idx + 1,
      lane: c.lane ?? "keyword",
    });
  });

  const droppedPlanes =
    evDropped && wikiDropped ? "both" : wikiDropped ? "wiki" : evDropped ? "evidence" : null;
  return {
    route: input.route,
    inject: items.length > 0,
    items,
    tokens: { evidence: evidenceTokens, wiki: wikiTokens, total: evidenceTokens + wikiTokens },
    droppedIds: dropped.sort().slice(0, 20),
    droppedPlanes,
    reason: items.length > 0 ? "selected" : "budget:too_small",
  };
}
