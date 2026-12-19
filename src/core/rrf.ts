/**
 * RRF 融合（数学模型 §6.5）。
 * 职责：对多条 lane 排名做加权倒数排名融合，保证有界、单调、确定性。
 * 边界：纯函数；lane 权重由调用方传入；不依赖具体 lane 实现。
 * 失败模式：空 lane/空候选返回 []。
 * 质量属性：UP-04、EXT-01、REL-04。
 */
import { RRF_K, RRF_MAX, RRF_WEIGHTS } from "../contracts/constants";

export interface LaneCandidate {
  id: string;
  score: number;
}

export interface Lane {
  name: string;
  weight: number;
  candidates: LaneCandidate[];
}

export interface FusedItem {
  id: string;
  score: number;
  ranks: Record<string, number>;
}

/** 对单条 lane 排序（分数降序，同分按 id 码元升序）并取第 rank 名。 */
export function rankLane(candidates: LaneCandidate[]): string[] {
  return [...candidates]
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((c) => c.id);
}

/** RRF：score(p)=Σ_l w_l/(k+r_l(p))；排序键 (-score, id)。 */
export function rrfFuse(lanes: Lane[], k = RRF_K): FusedItem[] {
  const acc = new Map<string, { score: number; ranks: Record<string, number> }>();
  for (const lane of lanes) {
    if (!Number.isFinite(lane.weight) || lane.weight <= 0) continue;
    const ordered = rankLane(lane.candidates);
    ordered.forEach((id, idx) => {
      const cur = acc.get(id) ?? { score: 0, ranks: {} };
      const rank = idx + 1;
      cur.score += lane.weight / (k + rank);
      cur.ranks[lane.name] = rank;
      acc.set(id, cur);
    });
  }
  return Array.from(acc.entries())
    .map(([id, v]) => ({ id, score: Math.round(v.score * 1e9) / 1e9, ranks: v.ranks }))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** 理论最大融合分（验证有界性）。 */
export function rrfUpperBound(k = RRF_K): number {
  const sum = Object.values(RRF_WEIGHTS).reduce((a, b) => a + b, 0);
  return sum / (k + 1);
}

export { RRF_MAX };
