/**
 * 健康巡检 DTO 运行时守卫（Host/Client 共用）：校验摘要、冲突/缺失/过期清单与工作区基线漂移。
 * 边界：仅校验 JSON 形状；不访问 Node/DOM、不执行写入语义。
 * 质量属性：FR-36、SEC-06、MNT-01。
 */
import type {
  HealthBaselineStateDto,
  HealthConflictKindDto,
  HealthOverviewDto,
  HealthStaleReasonDto,
} from "./dto";
import { PAGE_TYPES, isNum, isObj, isStr, isStrArray } from "./guards-core";

const HEALTH_CONFLICT_KINDS: ReadonlySet<string> = new Set<HealthConflictKindDto>([
  "version_variant",
  "duplicate_topic",
]);
const HEALTH_STALE_REASONS: ReadonlySet<string> = new Set<HealthStaleReasonDto>([
  "valid_until_expired",
  "inactive_long",
]);
const HEALTH_BASELINE_STATES: ReadonlySet<string> = new Set<HealthBaselineStateDto>([
  "unchanged",
  "changed",
  "not_imported",
]);

function isOptionalStr(v: unknown): boolean {
  return v === undefined || isStr(v);
}

export function isHealthOverviewDto(v: unknown): v is HealthOverviewDto {
  if (
    !isObj(v) ||
    !isStr(v.kb) ||
    !isStr(v.generatedAt) ||
    !isObj(v.summary) ||
    !isNum(v.summary.conflicts) ||
    !isNum(v.summary.missingApplicability) ||
    !isNum(v.summary.stale) ||
    !isStrArray(v.degraded)
  ) {
    return false;
  }
  if (
    !Array.isArray(v.conflictCandidates) ||
    !Array.isArray(v.missingApplicability) ||
    !Array.isArray(v.staleCandidates)
  ) {
    return false;
  }
  const conflictsOk = v.conflictCandidates.every(
    (c) =>
      isObj(c) &&
      isStr(c.kbId) &&
      Array.isArray(c.pageIds) &&
      c.pageIds.length === 2 &&
      isStr(c.pageIds[0]) &&
      isStr(c.pageIds[1]) &&
      Array.isArray(c.titles) &&
      c.titles.length === 2 &&
      isStr(c.titles[0]) &&
      isStr(c.titles[1]) &&
      isStr(c.kind) &&
      HEALTH_CONFLICT_KINDS.has(c.kind) &&
      isStr(c.detail),
  );
  const missingOk = v.missingApplicability.every(
    (m) =>
      isObj(m) &&
      isStr(m.kbId) &&
      isStr(m.pageId) &&
      isStr(m.title) &&
      isStr(m.type) &&
      PAGE_TYPES.has(m.type) &&
      isStr(m.detail),
  );
  const staleOk = v.staleCandidates.every(
    (s) =>
      isObj(s) &&
      isStr(s.kbId) &&
      isStr(s.pageId) &&
      isStr(s.title) &&
      isStr(s.reason) &&
      HEALTH_STALE_REASONS.has(s.reason) &&
      isStr(s.detail),
  );
  const drift = v.baselineDrift;
  const driftOk =
    drift === null ||
    (isObj(drift) &&
      isStr(drift.state) &&
      HEALTH_BASELINE_STATES.has(drift.state) &&
      isOptionalStr(drift.workspaceName) &&
      isStrArray(drift.affectedPageIds) &&
      isStr(drift.detail));
  return conflictsOk && missingOk && staleOk && driftOk;
}
