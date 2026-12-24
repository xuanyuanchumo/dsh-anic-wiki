/**
 * 提案有效期统一口径（L0 纯函数）：与 governance.proposalRetentionDays 配置保持一致。
 * 职责：把配置值规范到 1–365 天并计算 expiresAt；缺省/非法值回退常量 PROPOSAL_TTL_DAYS。
 * 边界：零 Node/DOM 依赖；不读写时钟以外的状态；不抛异常。
 * 质量属性：FR-14、FR-22、MNT-01。
 */
import { PROPOSAL_TTL_DAYS } from "../contracts/constants";

export function normalizeProposalTtlDays(raw: unknown): number {
  return typeof raw === "number" && Number.isFinite(raw)
    ? Math.max(1, Math.min(365, Math.floor(raw)))
    : PROPOSAL_TTL_DAYS;
}

/** 以 now 为基准计算提案过期时间（ISO 8601）；ttlDays 非法时回退默认 7 天。 */
export function proposalExpiresAt(now: Date, ttlDays?: unknown): string {
  const days = normalizeProposalTtlDays(ttlDays);
  return new Date(now.getTime() + days * 86_400_000).toISOString();
}
