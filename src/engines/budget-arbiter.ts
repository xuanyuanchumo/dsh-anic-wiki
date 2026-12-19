/**
 * 预算裁决引擎包装（纯函数在 core/budget.ts）。
 * 职责：根据配置组装预算并调用 arbitrateBudget；向 recall 暴露稳定类型。
 * 边界：不做检索/渲染；不读时钟。
 * 质量属性：UP-05、PERF-01、MNT-02。
 */
import type { AnicWikiConfig } from "../config";
import type { IntentRoute } from "../core/intent-score";
import type { BudgetCandidate, BudgetPlan } from "../core/budget";
import { arbitrateBudget } from "../core/budget";

export type { BudgetCandidate, BudgetItem, BudgetPlan } from "../core/budget";

export function budgetFromConfig(cfg: AnicWikiConfig): {
  max: number;
  evidenceMax: number;
  wikiMax: number;
} {
  return {
    max: cfg.recall.maxTokens,
    evidenceMax: cfg.recall.evidenceMaxTokens,
    wikiMax: cfg.recall.wikiMaxTokens,
  };
}

export function selectBudget(input: {
  route: IntentRoute;
  evidence: BudgetCandidate[];
  wiki: BudgetCandidate[];
  config?: AnicWikiConfig;
  budget?: { max: number; evidenceMax: number; wikiMax: number };
}): BudgetPlan {
  const budget = input.budget ?? (input.config ? budgetFromConfig(input.config) : undefined);
  return arbitrateBudget({
    route: input.route,
    evidence: input.evidence,
    wiki: input.wiki,
    ...(budget ? { budget } : {}),
  });
}
