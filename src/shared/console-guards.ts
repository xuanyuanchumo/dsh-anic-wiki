/**
 * 知识库详情 / 受控设置 / 模型切换 / 反馈 DTO 运行时守卫（Host/Client 共用）。
 * 边界：仅校验 JSON 形状；不接受额外执行语义，不访问 Node/DOM。
 * 质量属性：FR-31、SEC-06、MNT-01。
 */
import type {
  FeedbackListDto,
  FeedbackRecordDto,
  FeedbackResultDto,
  KnowledgeBaseDetailDto,
  KnowledgeBasePageDetailDto,
  KnowledgeBaseSummaryDto,
  ModelSwitchResultDto,
  SettingsDto,
} from "./dto";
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

export function isKnowledgeBaseDetailDto(v: unknown): v is KnowledgeBaseDetailDto {
  if (!isObj(v) || !isKbSummary(v.kb)) return false;
  if (typeof v.isDefaultWrite !== "boolean" || typeof v.inRecallScope !== "boolean") return false;
  if (typeof v.recallScopeAll !== "boolean" || typeof v.truncated !== "boolean") return false;
  if (!isStrArray(v.degraded)) return false;
  if (!Array.isArray(v.pages) || !Array.isArray(v.documents)) return false;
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
      isStr(d.importedAt),
  );
  return pagesOk && docsOk;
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
