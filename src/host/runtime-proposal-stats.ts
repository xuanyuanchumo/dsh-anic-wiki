/**
 * 知识库流转汇总：按知识库统计提案待审/总数（v0.14.0 从 runtime 装配拆分）。
 * 边界：仅读取提案存储，不修改状态；损坏记录缺 patch 时退回记录级 kbId。
 */
import type { ProposalStore } from "../stores/proposal-store";
import { proposalKbId } from "../shared/proposal-record";

export function createProposalStats(
  proposals: Pick<ProposalStore, "listAll">,
): (kbId: string) => Promise<{ pending: number; total: number }> {
  return async (kbId: string) => {
    const all = await proposals.listAll();
    let pending = 0;
    let total = 0;
    for (const rec of all) {
      const patch = (rec as Partial<typeof rec>).patch;
      const kb = patch ? proposalKbId(rec) : (rec.kbId ?? "general");
      if (kb !== kbId) continue;
      total += 1;
      if (rec.status === "pending") pending += 1;
    }
    return { pending, total };
  };
}
