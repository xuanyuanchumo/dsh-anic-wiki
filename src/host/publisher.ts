/**
 * 提案审批与原子提交编排：提案 → 宿主审批 → wiki.commit → 状态回写 + 事件。
 * 职责：始终经由 ApprovalAdapter；unavailable/denied 零写入；commit 失败记录 error 并抛出。
 * 边界：不生成提案、不选择页面；不绕过审批；不直接操作文件系统。
 * 失败模式：审批 unavailable → 保持 pending 返回 pending；denied → 更新状态返回 denied；commit 抛错 → 记录 error 后原样抛出。
 * 质量属性：FR-14/17、SEC-04、REL-03、OBS-01、MNT-01。
 */
import type { ActivityEvent } from "../contracts/events";
import type { ProposalRecord, WikiStore } from "../contracts/ports";
import type { ProposalStore } from "../stores/proposal-store";
import type { PublishResult } from "../tools/types";
import type { ApprovalAdapter } from "./approval-adapter";

export interface PublisherDeps {
  approval: ApprovalAdapter;
  proposals: ProposalStore;
  wiki: WikiStore;
  now: () => Date;
  emit: (event: ActivityEvent) => void;
  /** 可选提交后钩子（git 受管提交/同步）：失败不改变已提交提案结果。 */
  onCommitted?: (proposal: ProposalRecord) => Promise<void> | void;
}

export type ProposalPublisher = (
  proposal: ProposalRecord,
  hostExec?: unknown,
) => Promise<PublishResult>;

export function createProposalPublisher(deps: PublisherDeps): ProposalPublisher {
  const { approval, proposals, wiki, now, emit } = deps;
  /** 状态回写短暂重试（Windows 原子 rename 遇瞬时占用）；仍失败则记 error 事件，不回滚已提交页面。 */
  const markStatus = async (proposalId: string, status: "denied" | "committed"): Promise<void> => {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await proposals.updateStatus(proposalId, status);
        return;
      } catch (err) {
        lastErr = err;
        if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 10 * (attempt + 1)));
      }
    }
    emit({
      ts: now().toISOString(),
      type: "error",
      scope: "proposal_status",
      code: (lastErr as { code?: string } | null)?.code ?? "AW_INTERNAL",
      proposalId,
    });
  };
  return async (proposal, hostExec) => {
    const outcome = await approval.request(
      {
        proposalId: proposal.proposalId,
        title: proposal.patch.title,
        targetPageId: proposal.targetPageId,
        operation: proposal.patch.operation,
        origin: proposal.origin,
        summary: proposal.summary,
      },
      hostExec,
    );
    if (outcome === "unavailable") {
      emit({
        ts: now().toISOString(),
        type: "approval",
        proposalId: proposal.proposalId,
        status: "unavailable",
      });
      return {
        status: "pending",
        proposalId: proposal.proposalId,
        pageId: proposal.targetPageId,
        detail: "approval_unavailable",
      };
    }
    if (outcome === "denied") {
      await markStatus(proposal.proposalId, "denied");
      emit({
        ts: now().toISOString(),
        type: "approval",
        proposalId: proposal.proposalId,
        status: "denied",
      });
      return { status: "denied", proposalId: proposal.proposalId, pageId: proposal.targetPageId };
    }
    try {
      const committed = await wiki.commit(proposal, now().toISOString());
      await markStatus(proposal.proposalId, "committed");
      if (deps.onCommitted) {
        try {
          await deps.onCommitted(proposal);
        } catch (hookErr) {
          emit({
            ts: now().toISOString(),
            type: "error",
            scope: "storage_commit",
            code: (hookErr as { code?: string } | null)?.code ?? "AW_INTERNAL",
            proposalId: proposal.proposalId,
          });
        }
      }
      emit({
        ts: now().toISOString(),
        type: "approval",
        proposalId: proposal.proposalId,
        status: "committed",
        pageId: committed.pageId,
      });
      return {
        status: "committed",
        proposalId: proposal.proposalId,
        pageId: committed.pageId,
        sha256: committed.sha256,
      };
    } catch (err) {
      const code = (err as { code?: string } | null)?.code ?? "AW_INTERNAL";
      emit({
        ts: now().toISOString(),
        type: "error",
        scope: "commit",
        code,
        proposalId: proposal.proposalId,
      });
      throw err;
    }
  };
}
