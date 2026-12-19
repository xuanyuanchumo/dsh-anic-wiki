/**
 * 意图路由引擎（HeuristicRouter）。
 * 职责：应用配置路由覆盖、维护最近 5 轮命中率、调用纯打分函数。
 * 边界：不访问存储/宿主；最近命中窗口仅存布尔值，不含正文。
 * 失败模式：空查询返回 none；异常不抛出（纯函数不会抛）。
 * 质量属性：FR-06、SEC-03、EXT-03。
 */
import type { AnicWikiConfig } from "../config";
import type { IntentRoute, IntentResult } from "../core/intent-score";
import { scoreIntent } from "../core/intent-score";

export interface IntentRouterPort {
  route(query: string): IntentResult;
  recordOutcome(outcome: { evidenceHit: boolean; wikiHit: boolean }): void;
}

export class HeuristicRouter implements IntentRouterPort {
  private window: Array<{ evidenceHit: boolean; wikiHit: boolean }> = [];

  constructor(private readonly routeMode: AnicWikiConfig["recall"]["route"] = "auto") {}

  recordOutcome(outcome: { evidenceHit: boolean; wikiHit: boolean }): void {
    this.window.push(outcome);
    if (this.window.length > 5) this.window.shift();
  }

  private rates(): { evidenceHitRate: number; wikiHitRate: number } {
    if (this.window.length === 0) return { evidenceHitRate: 0, wikiHitRate: 0 };
    const e = this.window.filter((w) => w.evidenceHit).length / this.window.length;
    const w = this.window.filter((w) => w.wikiHit).length / this.window.length;
    return { evidenceHitRate: e, wikiHitRate: w };
  }

  route(query: string): IntentResult {
    const base = scoreIntent(query, this.rates());
    if (this.routeMode === "auto") return base;
    const override: IntentRoute = this.routeMode;
    return { ...base, route: base.route === "none" ? "none" : override };
  }
}
