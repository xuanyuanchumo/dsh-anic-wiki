/**
 * 知识库详情 / 受控设置 / 模型切换 / 反馈 DTO 运行时守卫（Host/Client 共用）。
 * 边界：仅校验 JSON 形状；不接受额外执行语义，不访问 Node/DOM。
 * 质量属性：FR-31、SEC-06、MNT-01。
 */
import type {
  FeedbackListDto,
  FeedbackRecordDto,
  FeedbackResultDto,
  HealthBaselineStateDto,
  HealthConflictKindDto,
  HealthOverviewDto,
  HealthStaleReasonDto,
  KnowledgeBaseDetailDto,
  KnowledgeBaseDocumentDetailDto,
  KnowledgeBasePageDetailDto,
  KnowledgeBaseSummaryDto,
  ModelSwitchResultDto,
  SettingsDto,
  SlicePaginationDto,
} from "./dto";
import { isDocumentSourceType } from "./document-source";
import {
  FEEDBACK_KINDS,
  KB_CAPTURE_MODES,
  KB_KINDS,
  PAGE_TYPES,
  RECALL_ROUTE_SETTINGS,
  isNum,
  isObj,
  isStr,
  isStrArray,
} from "./guards-core";

export function isKbSummary(v: unknown): v is KnowledgeBaseSummaryDto {
  if (!isObj(v)) return false;
  return (
    isStr(v.id) &&
    isStr(v.kind) &&
    KB_KINDS.has(v.kind) &&
    isStr(v.label) &&
    isStr(v.description) &&
    typeof v.builtin === "boolean" &&
    isStr(v.captureMode) &&
    KB_CAPTURE_MODES.has(v.captureMode) &&
    isNum(v.documents) &&
    isNum(v.pages)
  );
}

export function isSlicePaginationDto(v: unknown): v is SlicePaginationDto {
  return (
    isObj(v) &&
    isNum(v.page) &&
    Number.isInteger(v.page) &&
    v.page >= 1 &&
    isNum(v.pageSize) &&
    Number.isInteger(v.pageSize) &&
    v.pageSize >= 1 &&
    isNum(v.total) &&
    Number.isInteger(v.total) &&
    v.total >= 0 &&
    isNum(v.totalPages) &&
    Number.isInteger(v.totalPages) &&
    v.totalPages >= 1 &&
    typeof v.hasPrev === "boolean" &&
    typeof v.hasNext === "boolean"
  );
}

export function isKnowledgeBaseDetailDto(v: unknown): v is KnowledgeBaseDetailDto {
  if (!isObj(v) || !isKbSummary(v.kb)) return false;
  if (typeof v.isDefaultWrite !== "boolean" || typeof v.inRecallScope !== "boolean") return false;
  if (typeof v.recallScopeAll !== "boolean" || typeof v.truncated !== "boolean") return false;
  if (!isStrArray(v.degraded)) return false;
  if (!Array.isArray(v.pages) || !Array.isArray(v.documents)) return false;
  if (v.pagination !== undefined) {
    if (
      !isObj(v.pagination) ||
      !isSlicePaginationDto(v.pagination.pages) ||
      !isSlicePaginationDto(v.pagination.documents)
    ) {
      return false;
    }
  }
  const pagesOk = v.pages.every(
    (p) =>
      isObj(p) &&
      isStr(p.pageId) &&
      isStr(p.title) &&
      isStr(p.type) &&
      PAGE_TYPES.has(p.type) &&
      isStr(p.summary) &&
      isStr(p.updated) &&
      isNum(p.sources),
  );
  const docsOk = v.documents.every(
    (d) =>
      isObj(d) &&
      isStr(d.docId) &&
      isStr(d.sourceName) &&
      isNum(d.chunkCount) &&
      isStr(d.importedAt) &&
      (d.sourceType === undefined || isDocumentSourceType(d.sourceType)),
  );
  return pagesOk && docsOk;
}

export function isKnowledgeBaseDocumentDetailDto(v: unknown): v is KnowledgeBaseDocumentDetailDto {
  if (!isObj(v) || !isSlicePaginationDto(v.pagination)) return false;
  if (v.focusChunkId !== undefined && !isNum(v.focusChunkId)) return false;
  if (
    !isStr(v.kbId) ||
    !isStr(v.docId) ||
    !isStr(v.title) ||
    !isStr(v.sourceName) ||
    !isDocumentSourceType(v.sourceType) ||
    !isStr(v.sourceLabel) ||
    !isStr(v.importedAt) ||
    !isNum(v.chunkCount) ||
    !isNum(v.totalChars) ||
    !isStrArray(v.degraded) ||
    !Array.isArray(v.chunks)
  ) {
    return false;
  }
  return v.chunks.every(
    (c) =>
      isObj(c) && isNum(c.chunkId) && isNum(c.ordinal) && isStr(c.headingPath) && isStr(c.content),
  );
}

export function isKnowledgeBasePageDetailDto(v: unknown): v is KnowledgeBasePageDetailDto {
  return (
    isObj(v) &&
    isStr(v.kbId) &&
    isStr(v.pageId) &&
    isStr(v.title) &&
    isStr(v.type) &&
    PAGE_TYPES.has(v.type) &&
    isStr(v.summary) &&
    isStrArray(v.tags) &&
    isStrArray(v.aliases) &&
    isStr(v.updated) &&
    isStrArray(v.sources) &&
    isStr(v.body) &&
    typeof v.bodyTruncated === "boolean" &&
    isStrArray(v.degraded)
  );
}

export function isSettingsDto(v: unknown): v is SettingsDto {
  if (!isObj(v) || typeof v.editable !== "boolean" || !isStr(v.settingsReason)) return false;
  if (v.revision !== undefined && !isNum(v.revision)) return false;
  if (!isStrArray(v.degraded) || !isObj(v.config) || !isObj(v.model)) return false;
  const cfg = v.config;
  const kb = cfg.knowledgeBases;
  if (
    !isObj(kb) ||
    !isStr(kb.defaultWrite) ||
    !isStrArray(kb.recallScope) ||
    !Array.isArray(kb.items)
  ) {
    return false;
  }
  const kbItemsOk = kb.items.every(
    (it) =>
      isObj(it) &&
      isStr(it.id) &&
      isStr(it.kind) &&
      KB_KINDS.has(it.kind) &&
      isStr(it.label) &&
      (it.description === undefined || isStr(it.description)) &&
      typeof it.builtin === "boolean" &&
      isStr(it.captureMode) &&
      KB_CAPTURE_MODES.has(it.captureMode),
  );
  const comp = cfg.compilation;
  const recall = cfg.recall;
  const gov = cfg.governance;
  const obs = cfg.observability;
  const audit = cfg.audit;
  const ui = cfg.ui;
  const evidence = cfg.evidence;
  const compat = cfg.compat;
  const configOk =
    isObj(comp) &&
    isStr(comp.autoCaptureMode) &&
    KB_CAPTURE_MODES.has(comp.autoCaptureMode) &&
    typeof comp.llmEnabled === "boolean" &&
    isObj(recall) &&
    typeof recall.enabled === "boolean" &&
    isStr(recall.route) &&
    RECALL_ROUTE_SETTINGS.has(recall.route) &&
    isNum(recall.deadlineMs) &&
    isNum(recall.maxTokens) &&
    isNum(recall.evidenceMaxTokens) &&
    isNum(recall.wikiMaxTokens) &&
    isNum(recall.topK) &&
    isNum(recall.wikiTopK) &&
    isNum(recall.snapshotMaxTokens) &&
    isObj(gov) &&
    typeof gov.approvalRequired === "boolean" &&
    isNum(gov.proposalRetentionDays) &&
    isNum(gov.proposalMaxCount) &&
    isObj(obs) &&
    typeof obs.enabled === "boolean" &&
    isNum(obs.retentionDays) &&
    isObj(audit) &&
    typeof audit.sessionRecords === "boolean" &&
    isObj(ui) &&
    typeof ui.enabled === "boolean" &&
    isStr(ui.routePrefix) &&
    isNum(ui.maxSearchResults) &&
    isNum(ui.refreshIntervalMs) &&
    isObj(evidence) &&
    isNum(evidence.maxSourceBytes) &&
    typeof evidence.vectorEnabled === "boolean" &&
    isObj(compat) &&
    typeof compat.legacyToolNames === "boolean";
  if (!kbItemsOk || !configOk) return false;

  const model = v.model;
  if (typeof model.canSwitch !== "boolean" || !isStr(model.reason)) return false;
  if (model.current !== null) {
    if (
      !isObj(model.current) ||
      !isStr(model.current.provider) ||
      !isStr(model.current.model) ||
      (model.current.reasoningEffort !== undefined && !isStr(model.current.reasoningEffort))
    ) {
      return false;
    }
  }
  if (!Array.isArray(model.groups) || !Array.isArray(model.failures)) return false;
  const groupsOk = model.groups.every(
    (g) =>
      isObj(g) &&
      isStr(g.id) &&
      isStr(g.name) &&
      Array.isArray(g.models) &&
      g.models.every(
        (m) =>
          isObj(m) &&
          isStr(m.id) &&
          isStr(m.name) &&
          (m.description === undefined || isStr(m.description)) &&
          Array.isArray(m.reasoningEfforts) &&
          m.reasoningEfforts.every((e) => isObj(e) && isStr(e.id) && isStr(e.name)) &&
          (m.defaultReasoningEffort === undefined || isStr(m.defaultReasoningEffort)),
      ),
  );
  const failuresOk = model.failures.every(
    (f) => isObj(f) && isStr(f.id) && isStr(f.name) && isStr(f.message),
  );
  return groupsOk && failuresOk;
}

export function isFeedbackRecordDto(v: unknown): v is FeedbackRecordDto {
  return (
    isObj(v) &&
    isStr(v.kind) &&
    FEEDBACK_KINDS.has(v.kind) &&
    isStr(v.targetId) &&
    isStr(v.noteHash) &&
    isStr(v.createdAt)
  );
}

export function isFeedbackResultDto(v: unknown): v is FeedbackResultDto {
  return isObj(v) && v.recorded === true && isFeedbackRecordDto(v);
}

export function isFeedbackListDto(v: unknown): v is FeedbackListDto {
  return isObj(v) && Array.isArray(v.items) && v.items.every(isFeedbackRecordDto);
}

export function isModelSwitchResultDto(v: unknown): v is ModelSwitchResultDto {
  return (
    isObj(v) &&
    isObj(v.current) &&
    isStr(v.current.provider) &&
    isStr(v.current.model) &&
    (v.current.reasoningEffort === undefined || isStr(v.current.reasoningEffort))
  );
}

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
