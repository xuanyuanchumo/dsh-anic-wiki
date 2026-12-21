/**
 * 健康巡检只读 DTO（由 dto.ts 重导出）：与 awiki_lint 的 health 同口径。
 * 边界：纯类型，无运行时依赖；不下发完整基线哈希、文档路径或正文。
 */
import type { PageTypeDto } from "./page-types";
import type { StorageHealthDto } from "./storage-dto";

export type HealthConflictKindDto = "version_variant" | "duplicate_topic";
export type HealthStaleReasonDto = "valid_until_expired" | "inactive_long";
export type HealthBaselineStateDto = "unchanged" | "changed" | "not_imported";

export interface HealthConflictDto {
  kbId: string;
  pageIds: [string, string];
  titles: [string, string];
  kind: HealthConflictKindDto;
  detail: string;
}

export interface HealthMissingApplicabilityDto {
  kbId: string;
  pageId: string;
  title: string;
  type: PageTypeDto;
  detail: string;
}

export interface HealthStaleDto {
  kbId: string;
  pageId: string;
  title: string;
  reason: HealthStaleReasonDto;
  detail: string;
}

/** 工作区基线漂移只读摘要：不下发完整哈希与文档路径。 */
export interface HealthBaselineDriftDto {
  state: HealthBaselineStateDto;
  workspaceName?: string;
  affectedPageIds: string[];
  detail: string;
}

export interface HealthOverviewDto {
  kb: string;
  generatedAt: string;
  summary: {
    conflicts: number;
    missingApplicability: number;
    stale: number;
  };
  conflictCandidates: HealthConflictDto[];
  missingApplicability: HealthMissingApplicabilityDto[];
  staleCandidates: HealthStaleDto[];
  baselineDrift: HealthBaselineDriftDto | null;
  /** 存储体检扩展项（v0.5.0，可选）：旧 Host 可缺省。 */
  storage?: StorageHealthDto;
  degraded: string[];
}
