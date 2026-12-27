/**
 * 会话复盘领域类型：会话摘要、复盘候选、拒绝原因与聚类中间结构。
 * 边界：纯类型，不访问宿主/网络/文件。
 * 质量属性：FR-33、SEC-03、MNT-01。
 */
import type { AppliesTo } from "../shared/applicability";

export interface ReviewEventDigest {
  role: "user" | "assistant";
  text: string;
}

export interface ReviewSessionDigest {
  /** 会话 ID 的 sha256 前 16 位（禁止原始 ID）。 */
  sessionIdHash: string;
  /** 会话创建时间（毫秒时间戳）；仅用于确定性排序与说明。 */
  createdAt: number;
  events: ReviewEventDigest[];
}

export type ReviewConfidence = "low" | "medium" | "high";

export interface ReviewCandidate {
  candidateId: string;
  problem: string;
  solution: string;
  applicability: AppliesTo;
  confidence: ReviewConfidence;
  /** 去重、排序后的会话 ID 哈希（≥2）。 */
  evidenceSessionIds: string[];
  similarity: number;
  sessionCount: number;
}

export interface ReviewRejected {
  reason: string;
  sessionCount: number;
}

export interface ReviewBuildResult {
  candidates: ReviewCandidate[];
  rejected: ReviewRejected[];
  turnsConsidered: number;
}

export interface ReviewTurn {
  sessionIdHash: string;
  problem: string;
  solution: string;
  terms: Set<string>;
  language: string;
  version?: string;
}

export interface ReviewCluster {
  language: string;
  turns: ReviewTurn[];
  sessionHashes: Set<string>;
}
