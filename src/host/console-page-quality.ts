/**
 * 页面质量诊断 Host 适配（v0.17.0，FR-90）：把 WikiStore 原始页面归一化为评分快照并计算单页诊断。
 * 职责：只读 listPages + 纯函数 buildPageQualityDiagnosis；同库活跃页面集合与健康质量统计一致。
 * 边界：listPages 异常/畸形条目 fail-soft 返回 undefined，不阻断页面详情；归档/被取代页返回 undefined。
 * 失败模式：listPages 拒绝时不输出质量字段；页面缺 pageId 或类型非法跳过该条目。
 * 质量属性：FR-90、REL-05、SEC-03、MNT-01。
 */
import type { PageRecord } from "../contracts/ports";
import type { KnowledgeBasePageQualityDto } from "../shared/kb-dto";
import { pageKnowledgeBaseId } from "../shared/knowledge-bases";
import { buildPageQualityDiagnosis } from "../engines/quality-diagnosis";
import type { QualityScorePage } from "../engines/quality";
import { asPageType } from "./console-page";
import type { ConsoleKbDeps } from "./console-kb-context";

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
}

function asAppliesTo(value: unknown): PageRecord["appliesTo"] | undefined {
  const src = asRecord(value);
  if (!src) return undefined;
  const out: NonNullable<PageRecord["appliesTo"]> = {};
  for (const key of ["language", "versionRange", "environment"] as const) {
    if (typeof src[key] === "string" && src[key]) out[key] = src[key];
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** 原始页面对象 → 质量评分最小快照；缺 pageId 返回 null。 */
export function normalizeQualityPage(raw: unknown): QualityScorePage | null {
  const page = asRecord(raw);
  if (!page) return null;
  const pageId = typeof page.pageId === "string" ? page.pageId.trim() : "";
  if (!pageId) return null;
  const type = asPageType(page.type);
  const kbId = typeof page.kbId === "string" ? page.kbId : undefined;
  const appliesTo = asAppliesTo(page.appliesTo);
  return {
    pageId,
    title: typeof page.title === "string" ? page.title : "",
    type,
    summary: typeof page.summary === "string" ? page.summary : "",
    body: typeof page.body === "string" ? page.body : "",
    sources: asStringArray(page.sources),
    updated: typeof page.updated === "string" ? page.updated : "",
    ...(kbId ? { kbId } : {}),
    ...(appliesTo ? { appliesTo } : {}),
    ...(typeof page.validUntil === "string" && page.validUntil
      ? { validUntil: page.validUntil }
      : {}),
    ...(typeof page.supersededBy === "string" && page.supersededBy
      ? { supersededBy: page.supersededBy }
      : {}),
    ...(page.archived === true ? { archived: true } : {}),
  };
}

function ownerKbOf(page: QualityScorePage): string {
  return pageKnowledgeBaseId({
    type: page.type,
    ...(page.kbId ? { kbId: page.kbId } : {}),
  });
}

/** 为指定知识库页面计算质量诊断；列表不可用或页面不活跃时返回 undefined。 */
export async function loadPageQuality(
  deps: ConsoleKbDeps,
  kbId: string,
  rawPage: Record<string, unknown>,
): Promise<KnowledgeBasePageQualityDto | undefined> {
  const target = normalizeQualityPage(rawPage);
  if (!target || ownerKbOf(target) !== kbId) return undefined;
  let rawList: unknown[];
  try {
    rawList = await deps.wiki.listPages();
  } catch {
    return undefined;
  }
  const pages: QualityScorePage[] = [];
  let hasTarget = false;
  for (const item of rawList) {
    const normalized = normalizeQualityPage(item);
    if (!normalized || ownerKbOf(normalized) !== kbId) continue;
    if (normalized.pageId === target.pageId) hasTarget = true;
    pages.push(normalized);
  }
  if (!hasTarget) pages.push(target);
  const nowIso = deps.now ? deps.now() : new Date().toISOString();
  return buildPageQualityDiagnosis(target, pages, nowIso) ?? undefined;
}
