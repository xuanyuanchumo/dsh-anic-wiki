/**
 * Wiki 健康巡检（愿景 5，纯函数）：生成治理提案建议，不自动裁决冲突、不自动迁移状态。
 * 职责：冲突候选（同库同主题/别名相交，区分版本变体与重复）、适用性标签缺失、过期/长期未更新 stale 候选、
 *       工作区事实基线漂移（Phase 2C：提示仍引用旧基线的页面）。
 * 边界：只读页面快照与可选基线探测；每类候选有限额；输出确定性排序，便于测试与人工复核。
 * 质量属性：FR-15、FR-30、FR-32、REL-04、SEC-05。
 */
import type { PageRecord } from "../contracts/ports";
import { isApplicabilityMissing, STALE_CANDIDATE_DAYS } from "../shared/applicability";
import { pageKnowledgeBaseId } from "../shared/knowledge-bases";
import { buildKnowledgeQualityReport, type KnowledgeQualityReport } from "./quality";

const MAX_CONFLICT_PAIRS = 10;
const MAX_MISSING = 20;
const MAX_STALE = 20;
const MAX_BASELINE_PAGES = 20;

export type HealthConflictKind = "version_variant" | "duplicate_topic";

export interface HealthConflictCandidate {
  kbId: string;
  pageIds: [string, string];
  titles: [string, string];
  kind: HealthConflictKind;
  detail: string;
}

export interface HealthMissingApplicability {
  kbId: string;
  pageId: string;
  title: string;
  type: PageRecord["type"];
  detail: string;
}

export interface HealthStaleCandidate {
  kbId: string;
  pageId: string;
  title: string;
  reason: "valid_until_expired" | "inactive_long";
  detail: string;
}

export interface HealthReport {
  generatedAt: string;
  conflictCandidates: HealthConflictCandidate[];
  missingApplicability: HealthMissingApplicability[];
  staleCandidates: HealthStaleCandidate[];
  summary: {
    conflicts: number;
    missingApplicability: number;
    stale: number;
  };
  /** 知识质量四维评分（纯只读，不参与 summary 形状与 ok 判定）。 */
  quality: KnowledgeQualityReport;
  /** 工作区基线漂移（仅当调用方提供基线探测时出现；不参与 ok 判定）。 */
  baselineDrift?: HealthBaselineDrift;
}

export type BaselineDriftState = "unchanged" | "changed" | "not_imported";

/** 调用方从 ImportService/索引探测出的工作区基线快照（纯数据输入，便于单测）。 */
export interface WorkspaceBaselineProbe {
  docId: string;
  workspaceName?: string;
  currentWorkspaceHash: string;
  /** 证据索引中最近一次导入的基线 workspaceHash；缺失表示尚未导入或无元数据。 */
  indexedWorkspaceHash?: string;
}

export interface HealthBaselineDrift {
  docId: string;
  workspaceName?: string;
  state: BaselineDriftState;
  currentWorkspaceHash: string;
  indexedWorkspaceHash?: string;
  /** 仍引用该基线文档的未取代页面（去重、排序、最多 MAX_BASELINE_PAGES 个）。 */
  affectedPageIds: string[];
  detail: string;
}

/** 收集 sources 引用指定工作区基线文档的未取代页面（去重、排序、限额）。 */
export function collectBaselineAffectedPages(
  pages: readonly PageRecord[],
  docId: string,
  max = MAX_BASELINE_PAGES,
): string[] {
  const prefix = `${docId}#`;
  const ids = new Set<string>();
  for (const page of pages) {
    if (page.supersededBy || page.archived) continue;
    if (page.sources.some((s) => s === docId || s.startsWith(prefix))) ids.add(page.pageId);
  }
  return Array.from(ids).sort().slice(0, Math.max(0, max));
}

function buildBaselineDrift(
  pages: readonly PageRecord[],
  probe: WorkspaceBaselineProbe | undefined,
): HealthBaselineDrift | undefined {
  if (!probe || !probe.docId) return undefined;
  const indexed = probe.indexedWorkspaceHash;
  const state: BaselineDriftState =
    indexed === undefined
      ? "not_imported"
      : indexed === probe.currentWorkspaceHash
        ? "unchanged"
        : "changed";
  const affectedPageIds =
    state === "changed" ? collectBaselineAffectedPages(pages, probe.docId) : [];
  const current = probe.currentWorkspaceHash.slice(0, 12);
  const detail =
    state === "changed"
      ? `工作区基线已变化（${(indexed ?? "").slice(0, 12)} → ${current}），${affectedPageIds.length} 个页面仍引用旧基线，建议重新运行 awiki_compile({workspaceBaseline:true}) 并复核`
      : state === "not_imported"
        ? "工作区基线尚未导入证据索引，可运行 awiki_compile({workspaceBaseline:true}) 生成项目事实基线"
        : "工作区基线与证据索引一致";
  return {
    docId: probe.docId,
    ...(probe.workspaceName ? { workspaceName: probe.workspaceName } : {}),
    state,
    currentWorkspaceHash: probe.currentWorkspaceHash,
    ...(indexed !== undefined ? { indexedWorkspaceHash: indexed } : {}),
    affectedPageIds,
    detail,
  };
}

export function normalizeTopicLabel(value: string): string {
  return value
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[\s_\-./]+/g, " ")
    .replace(/[，。；：、,!?;:'"“”‘’（）()]+/g, "")
    .trim();
}

function appliesSignature(page: PageRecord): string {
  const a = page.appliesTo;
  return [
    a?.language?.trim().toLowerCase() ?? "",
    a?.versionRange?.trim() ?? "",
    a?.environment?.trim().toLowerCase() ?? "",
  ].join("|");
}

function describeApplies(page: PageRecord): string {
  const a = page.appliesTo;
  if (!a) return "未声明";
  const parts = [
    a.language ? `language=${a.language}` : "",
    a.versionRange ? `versionRange=${a.versionRange}` : "",
    a.environment ? `environment=${a.environment}` : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(", ") : "未声明";
}

/** 单页的规范化主题标签（标题 + 别名，去重、去空）；冲突候选与倒排桶共用同一口径。 */
function topicLabels(page: PageRecord): string[] {
  const keys = new Set<string>();
  const title = normalizeTopicLabel(page.title);
  if (title) keys.add(title);
  for (const alias of page.aliases) {
    const n = normalizeTopicLabel(alias);
    if (n) keys.add(n);
  }
  return Array.from(keys);
}

/**
 * 确定性巡检：仅同库共享规范化标题/别名的页面构成冲突候选。
 * 复杂度：标签倒排桶把两两比较从 O(N²) 收敛到 O(Σ标签 + 冲突对数)，输出顺序仍为 (i, j) 升序取前 10 对。
 */
export function buildHealthReport(
  pages: readonly PageRecord[],
  nowIso: string,
  baseline?: WorkspaceBaselineProbe,
): HealthReport {
  const nowMs = Date.parse(nowIso);
  const validNowMs = Number.isFinite(nowMs);
  const sorted = [...pages].sort((x, y) =>
    `${pageKnowledgeBaseId(x)}\u0000${x.pageId}`.localeCompare(
      `${pageKnowledgeBaseId(y)}\u0000${y.pageId}`,
    ),
  );

  const labelsByIndex: string[][] = [];
  const labelBuckets = new Map<string, number[]>();
  for (let i = 0; i < sorted.length; i += 1) {
    const page = sorted[i]!;
    const labels = page.supersededBy || page.archived ? [] : topicLabels(page);
    labelsByIndex.push(labels);
    const kbId = pageKnowledgeBaseId(page);
    for (const label of labels) {
      const key = `${kbId}\u0000${label}`;
      const bucket = labelBuckets.get(key);
      if (bucket) bucket.push(i);
      else labelBuckets.set(key, [i]);
    }
  }

  const conflictCandidates: HealthConflictCandidate[] = [];
  for (let i = 0; i < sorted.length && conflictCandidates.length < MAX_CONFLICT_PAIRS; i += 1) {
    const labels = labelsByIndex[i]!;
    if (labels.length === 0) continue;
    const a = sorted[i]!;
    const kbA = pageKnowledgeBaseId(a);
    const partnerIndexes = new Set<number>();
    for (const label of labels) {
      for (const j of labelBuckets.get(`${kbA}\u0000${label}`) ?? []) {
        if (j > i) partnerIndexes.add(j);
      }
    }
    if (partnerIndexes.size === 0) continue;
    const orderedPartners = Array.from(partnerIndexes).sort((x, y) => x - y);
    for (const j of orderedPartners) {
      if (conflictCandidates.length >= MAX_CONFLICT_PAIRS) break;
      const b = sorted[j]!;
      if (a.pageId === b.pageId) continue;
      const hasA = Boolean(a.appliesTo && Object.keys(a.appliesTo).length > 0);
      const hasB = Boolean(b.appliesTo && Object.keys(b.appliesTo).length > 0);
      const varies = hasA && hasB && appliesSignature(a) !== appliesSignature(b);
      const kind: HealthConflictKind = varies ? "version_variant" : "duplicate_topic";
      const detail = varies
        ? `同主题但适用性声明不同（${describeApplies(a)}；${describeApplies(b)}），可能为版本/环境变体，建议人工裁决`
        : "同库出现重复主题页面，建议人工合并或标注取代关系";
      conflictCandidates.push({
        kbId: kbA,
        pageIds: [a.pageId, b.pageId],
        titles: [a.title, b.title],
        kind,
        detail,
      });
    }
  }

  const missingApplicability: HealthMissingApplicability[] = [];
  for (const page of sorted) {
    if (missingApplicability.length >= MAX_MISSING) break;
    if (page.supersededBy || page.archived) continue;
    const kbId = pageKnowledgeBaseId(page);
    if (kbId !== "experience" && kbId !== "project") continue;
    if (page.type === "daily" || page.type === "query") continue;
    if (!isApplicabilityMissing(page.appliesTo)) continue;
    missingApplicability.push({
      kbId,
      pageId: page.pageId,
      title: page.title,
      type: page.type,
      detail: `建议补充 appliesTo（language/versionRange/environment），降低多版本召回混淆风险`,
    });
  }

  const staleCandidates: HealthStaleCandidate[] = [];
  const staleThresholdMs = STALE_CANDIDATE_DAYS * 86_400_000;
  for (const page of sorted) {
    if (staleCandidates.length >= MAX_STALE) break;
    if (page.supersededBy || page.archived) continue;
    const kbId = pageKnowledgeBaseId(page);
    const untilMs = page.validUntil ? Date.parse(page.validUntil) : NaN;
    if (validNowMs && Number.isFinite(untilMs) && untilMs <= nowMs) {
      staleCandidates.push({
        kbId,
        pageId: page.pageId,
        title: page.title,
        reason: "valid_until_expired",
        detail: `validUntil ${page.validUntil} 已过期，建议人工确认是否标记 supersededBy 或更新有效期`,
      });
      continue;
    }
    const updatedMs = Date.parse(page.updated);
    if (validNowMs && Number.isFinite(updatedMs) && nowMs - updatedMs >= staleThresholdMs) {
      staleCandidates.push({
        kbId,
        pageId: page.pageId,
        title: page.title,
        reason: "inactive_long",
        detail: `超过 ${STALE_CANDIDATE_DAYS} 天未更新（updated ${page.updated}），建议复核是否仍有效或补充标签`,
      });
    }
  }

  const baselineDrift = buildBaselineDrift(sorted, baseline);
  const quality = buildKnowledgeQualityReport(sorted, nowIso);
  return {
    generatedAt: nowIso,
    conflictCandidates,
    missingApplicability,
    staleCandidates,
    summary: {
      conflicts: conflictCandidates.length,
      missingApplicability: missingApplicability.length,
      stale: staleCandidates.length,
    },
    quality,
    ...(baselineDrift ? { baselineDrift } : {}),
  };
}
