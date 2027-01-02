/**
 * 知识质量评分（L2 纯函数，数学模型 §18）：对未取代 Wiki 页面计算可解释的四维质量分。
 * 职责：完整性 40 + 可追溯性 25 + 时效性 20 + 连通性 15 = 100，输出等级、分级分布与薄弱页面。
 * 技能页完整性含 Procedure / Verification 与适用性声明（见 knowledge-standard）；
 * 边界：只读 PageRecord 快照；不修改页面、不调用 LLM、不写 ErrorBook；确定性排序与限额。
 * 失败模式：空页面集合返回 grade="none" 与零值；非法时间按 0 分处理。
 * 质量属性：FR-81、REL-04、UP-07、SEC-05。
 */
import type { PageRecord } from "../contracts/ports";
import { extractWikilinks } from "../core/graph";
import { pageKnowledgeBaseId } from "../shared/knowledge-bases";
import { PAGE_BASE_SECTIONS, SKILL_EXTRA_SECTIONS } from "../shared/knowledge-standard";

/** 质量评分所需的最小页面快照（PageRecord 结构兼容；Host/工具归一化后传入）。 */
export interface QualityScorePage {
  pageId: string;
  title?: string;
  type: PageRecord["type"];
  summary?: string;
  body?: string;
  sources?: string[];
  appliesTo?: PageRecord["appliesTo"];
  updated?: string;
  validUntil?: string;
  kbId?: string;
  supersededBy?: string;
  archived?: boolean;
}

export const QUALITY_DIMENSIONS = [
  "completeness",
  "traceability",
  "freshness",
  "connectivity",
] as const;
export type QualityDimension = (typeof QUALITY_DIMENSIONS)[number];

export type QualityGrade = "A" | "B" | "C" | "D";
export type QualityOverallGrade = QualityGrade | "none";

export interface QualityPageScore {
  kbId: string;
  pageId: string;
  title: string;
  type: PageRecord["type"];
  score: number;
  grade: QualityGrade;
  weak: QualityDimension[];
}

export interface KnowledgeQualityReport {
  pages: number;
  averageScore: number;
  grade: QualityOverallGrade;
  gradeCounts: Record<QualityGrade, number>;
  lowQualityCount: number;
  dimensionAverages: Record<QualityDimension, number>;
  lowQuality: QualityPageScore[];
}

export const QUALITY_DIMENSION_MAX: Readonly<Record<QualityDimension, number>> = Object.freeze({
  completeness: 40,
  traceability: 25,
  freshness: 20,
  connectivity: 15,
});
export const QUALITY_LOW_THRESHOLD = 60;
export const MAX_LOW_QUALITY_ITEMS = 20;
const DAY_MS = 86_400_000;
const EVIDENCE_REF_RE = /^[a-f0-9]{16}#[0-9]+(?:@[a-f0-9]{16})?$/;
const SESSION_REF_RE = /^session:[a-f0-9]{16}$/;
const WIKILINK_REF_RE = /^\[\[[a-z0-9][a-z0-9-_]{0,63}\]\]$/;
const PLACEHOLDER_RE = /^[-*]\s*(?:（待补充）|\(待补充\)|（无）|\(无\))$/;

export function gradeOf(score: number): QualityGrade {
  if (score >= 85) return "A";
  if (score >= 70) return "B";
  if (score >= 55) return "C";
  return "D";
}

export function sectionContent(body: string, heading: string): string | null {
  const lines = body.split(/\r?\n/);
  const index = lines.findIndex((line) => line.trim() === heading);
  if (index < 0) return null;
  const content: string[] = [];
  for (let i = index + 1; i < lines.length; i += 1) {
    if (/^##\s+/.test(lines[i]!.trim())) break;
    content.push(lines[i]!);
  }
  return content.join("\n");
}

export function hasSubstantiveContent(section: string | null): boolean {
  if (section === null) return false;
  return section
    .split(/\r?\n/)
    .map((line) => line.trim())
    .some((line) => line !== "" && !PLACEHOLDER_RE.test(line));
}

function hasApplicability(page: QualityScorePage): boolean {
  const a = page.appliesTo;
  if (!a || typeof a !== "object") return false;
  return Boolean(
    (a.language ?? "").trim() || (a.versionRange ?? "").trim() || (a.environment ?? "").trim(),
  );
}

function completenessScore(page: QualityScorePage, body: string): number {
  const titleOk = (page.title ?? "").trim().length > 0;
  const summaryOk = (page.summary ?? "").trim().length > 0;
  if (page.type === "daily" || page.type === "query") {
    const bodyLen = body.replace(/\s+/g, "").length;
    return (
      (titleOk ? 10 : 0) +
      (summaryOk ? 10 : 0) +
      (bodyLen >= 40 ? 10 : 0) +
      (bodyLen >= 160 ? 10 : 0)
    );
  }
  if (page.type === "skill") {
    // 技能页 40 分：标题/摘要 8 + 通用三节 6 + Procedure/Verification 24 + 适用性 2。
    // 技能专属章节占比 60%，缺失时完整性必然落入薄弱维度（<60%）。
    let score = (titleOk ? 4 : 0) + (summaryOk ? 4 : 0);
    for (const heading of PAGE_BASE_SECTIONS) {
      const section = sectionContent(body, heading);
      if (section !== null) score += 1;
      if (hasSubstantiveContent(section)) score += 1;
    }
    for (const heading of SKILL_EXTRA_SECTIONS) {
      const section = sectionContent(body, heading);
      if (section !== null) score += 6;
      if (hasSubstantiveContent(section)) score += 6;
    }
    if (hasApplicability(page)) score += 2;
    return score;
  }
  let score = (titleOk ? 5 : 0) + (summaryOk ? 5 : 0);
  for (const heading of PAGE_BASE_SECTIONS) {
    const section = sectionContent(body, heading);
    if (section !== null) score += 5;
    if (hasSubstantiveContent(section)) score += 5;
  }
  return score;
}

export function isValidTrace(source: string): boolean {
  return (
    EVIDENCE_REF_RE.test(source) || SESSION_REF_RE.test(source) || WIKILINK_REF_RE.test(source)
  );
}

function traceabilityScore(page: QualityScorePage): number {
  const valid = new Set(
    (page.sources ?? []).filter((s) => typeof s === "string" && isValidTrace(s)),
  );
  if (valid.size === 0) return 0;
  return valid.size === 1 ? 15 : 25;
}

function freshnessScore(page: QualityScorePage, nowMs: number): number {
  if (!Number.isFinite(nowMs)) return 0;
  const untilMs = page.validUntil ? Date.parse(page.validUntil) : NaN;
  if (Number.isFinite(untilMs) && untilMs <= nowMs) return 0;
  const updatedMs = Date.parse(page.updated ?? "");
  if (!Number.isFinite(updatedMs)) return 0;
  const ageDays = Math.max(0, (nowMs - updatedMs) / DAY_MS);
  if (ageDays <= 90) return 20;
  if (ageDays <= 180) return 12;
  if (ageDays <= 365) return 6;
  return 2;
}

function connectivityScore(
  pageId: string,
  outLinks: Map<string, Set<string>>,
  inCounts: Map<string, number>,
): number {
  const out = outLinks.get(pageId)?.size ?? 0;
  const inbound = inCounts.get(pageId) ?? 0;
  return Math.min(15, (out > 0 ? 5 : 0) + Math.min(10, inbound * 5));
}

export function weakDimensions(scores: Record<QualityDimension, number>): QualityDimension[] {
  return QUALITY_DIMENSIONS.filter((dim) => scores[dim] / QUALITY_DIMENSION_MAX[dim] < 0.6);
}

/** 基于活跃页面集合构建页内出链与入链计数（与质量报告完全同源）。 */
export function buildQualityLinkIndex(active: readonly QualityScorePage[]): {
  outLinks: Map<string, Set<string>>;
  inCounts: Map<string, number>;
} {
  const activeIds = new Set(active.map((p) => p.pageId));
  const outLinks = new Map<string, Set<string>>();
  const inCounts = new Map<string, number>();
  for (const page of active) {
    const targets = new Set(
      extractWikilinks(page.body ?? "").filter((id) => id !== page.pageId && activeIds.has(id)),
    );
    outLinks.set(page.pageId, targets);
    for (const target of targets) inCounts.set(target, (inCounts.get(target) ?? 0) + 1);
  }
  return { outLinks, inCounts };
}

/** 计算单页四维得分（质量报告与页面质量诊断共用，避免口径漂移）。 */
export function computePageDimensions(
  page: QualityScorePage,
  outLinks: Map<string, Set<string>>,
  inCounts: Map<string, number>,
  nowMs: number,
): Record<QualityDimension, number> {
  const body = page.body ?? "";
  return {
    completeness: completenessScore(page, body),
    traceability: traceabilityScore(page),
    freshness: freshnessScore(page, nowMs),
    connectivity: connectivityScore(page.pageId, outLinks, inCounts),
  };
}

/** 对给定页面快照构建质量报告；自动过滤已取代页面并稳定排序。 */
export function buildKnowledgeQualityReport(
  pages: readonly QualityScorePage[],
  nowIso: string,
): KnowledgeQualityReport {
  const active = pages
    .filter((p) => !p.supersededBy && !p.archived)
    .slice()
    .sort((a, b) => {
      const ka = `${pageKnowledgeBaseId(a)}\u0000${a.pageId}`;
      const kb = `${pageKnowledgeBaseId(b)}\u0000${b.pageId}`;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
  const gradeCounts: Record<QualityGrade, number> = { A: 0, B: 0, C: 0, D: 0 };
  const dimensionSums: Record<QualityDimension, number> = {
    completeness: 0,
    traceability: 0,
    freshness: 0,
    connectivity: 0,
  };
  if (active.length === 0) {
    return {
      pages: 0,
      averageScore: 0,
      grade: "none",
      gradeCounts,
      lowQualityCount: 0,
      dimensionAverages: { ...dimensionSums },
      lowQuality: [],
    };
  }
  const { outLinks, inCounts } = buildQualityLinkIndex(active);
  const nowMs = Date.parse(nowIso);
  const allScores: QualityPageScore[] = [];
  let totalScore = 0;
  for (const page of active) {
    const dims = computePageDimensions(page, outLinks, inCounts, nowMs);
    for (const dim of QUALITY_DIMENSIONS) dimensionSums[dim] += dims[dim];
    const score = Math.max(
      0,
      Math.min(
        100,
        QUALITY_DIMENSIONS.reduce((sum, dim) => sum + dims[dim], 0),
      ),
    );
    const grade = gradeOf(score);
    gradeCounts[grade] += 1;
    totalScore += score;
    allScores.push({
      kbId: pageKnowledgeBaseId(page),
      pageId: page.pageId,
      title: page.title ?? "",
      type: page.type,
      score,
      grade,
      weak: weakDimensions(dims),
    });
  }
  const averageScore = Math.round(totalScore / active.length);
  const low = allScores
    .filter((item) => item.score < QUALITY_LOW_THRESHOLD)
    .sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      const ka = `${a.kbId}\u0000${a.pageId}`;
      const kb = `${b.kbId}\u0000${b.pageId}`;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
  const dimensionAverages = {} as Record<QualityDimension, number>;
  for (const dim of QUALITY_DIMENSIONS) {
    dimensionAverages[dim] = Math.round(dimensionSums[dim] / active.length);
  }
  return {
    pages: active.length,
    averageScore,
    grade: gradeOf(averageScore),
    gradeCounts,
    lowQualityCount: low.length,
    dimensionAverages,
    lowQuality: low.slice(0, MAX_LOW_QUALITY_ITEMS).map((item) => ({
      ...item,
      title: Array.from(item.title).slice(0, 160).join(""),
    })),
  };
}
