/**
 * 单页质量诊断（v0.17.0，FR-90）：把四维质量分展开为可解释的薄弱维度与修复建议。
 * 职责：复用 engines/quality 的评分原语与活跃页集合口径，输出 score/grade/weak/dimensions/hints。
 * 边界：纯函数；只读页面快照；归档页/被取代页/失效时点返回 null；确定性顺序与上限 8 条建议。
 * 失败模式：非法时间按 0 分处理（沿用质量报告）；空页面集合返回 null。
 * 质量属性：FR-90、REL-04、UP-07、SEC-05、MNT-01。
 */
import type {
  KnowledgeBasePageQualityDto,
  KnowledgeBaseQualityDimensionDto,
} from "../shared/kb-dto";
import { PAGE_BASE_SECTIONS, SKILL_EXTRA_SECTIONS } from "../shared/knowledge-standard";
import {
  QUALITY_DIMENSION_MAX,
  QUALITY_DIMENSIONS,
  buildQualityLinkIndex,
  computePageDimensions,
  gradeOf,
  hasSubstantiveContent,
  isValidTrace,
  sectionContent,
  weakDimensions,
  type QualityScorePage,
} from "./quality";

export const MAX_PAGE_QUALITY_HINTS = 8;
const DAY_MS = 86_400_000;

type Hint = { dimension: KnowledgeBaseQualityDimensionDto; code: string; text: string };

function completenessHints(page: QualityScorePage, body: string): Hint[] {
  const hints: Hint[] = [];
  const push = (code: string, text: string) =>
    hints.push({ dimension: "completeness", code, text });
  if ((page.title ?? "").trim().length === 0) push("missing_title", "补充页面标题");
  if ((page.summary ?? "").trim().length === 0) push("missing_summary", "补充摘要（1–2 句）");
  const bodyLen = body.replace(/\s+/g, "").length;
  if (page.type === "daily" || page.type === "query") {
    if (bodyLen < 40) push("body_too_short", "补充正文要点（至少 40 字符）");
    else if (bodyLen < 160) push("body_brief", "补充更多背景与步骤（建议 ≥160 字符）");
    return hints;
  }
  const missingBase: string[] = [];
  const missingSkill: string[] = [];
  let emptySections = 0;
  for (const heading of PAGE_BASE_SECTIONS) {
    const section = sectionContent(body, heading);
    if (section === null) missingBase.push(heading.replace(/^##\s+/, ""));
    else if (!hasSubstantiveContent(section)) emptySections += 1;
  }
  if (missingBase.length > 0) push("missing_sections", `补充章节：${missingBase.join("、")}`);
  if (page.type === "skill") {
    for (const heading of SKILL_EXTRA_SECTIONS) {
      const section = sectionContent(body, heading);
      if (section === null) missingSkill.push(heading.replace(/^##\s+/, ""));
      else if (!hasSubstantiveContent(section)) emptySections += 1;
    }
    if (missingSkill.length > 0) {
      push("missing_skill_sections", `补充技能页必要章节：${missingSkill.join("、")}`);
    }
    const a = page.appliesTo;
    const hasApplicability = Boolean(
      a &&
      typeof a === "object" &&
      ((a.language ?? "").trim() || (a.versionRange ?? "").trim() || (a.environment ?? "").trim()),
    );
    if (!hasApplicability) {
      push(
        "missing_applicability",
        "声明适用范围（appliesTo 的 language / versionRange / environment）",
      );
    }
  }
  if (emptySections > 0) {
    push("empty_sections", `为 ${emptySections} 个占位或空章节补充实质内容`);
  }
  return hints;
}

function traceabilityHints(page: QualityScorePage): Hint[] {
  const valid = new Set(
    (page.sources ?? []).filter((s) => typeof s === "string" && isValidTrace(s)),
  );
  if (valid.size === 0) {
    return [
      {
        dimension: "traceability",
        code: "no_trace",
        text: "补充至少 1 条可追溯来源（docId#chunkId、session:… 或 [[pageId]]）",
      },
    ];
  }
  if (valid.size === 1) {
    return [
      {
        dimension: "traceability",
        code: "single_trace",
        text: "再补充 1 条可追溯来源以获得完整可追溯分",
      },
    ];
  }
  return [];
}

function freshnessHints(page: QualityScorePage, nowMs: number): Hint[] {
  if (!Number.isFinite(nowMs)) {
    return [{ dimension: "freshness", code: "invalid_now", text: "时钟无效，无法评估时效性" }];
  }
  const untilMs = page.validUntil ? Date.parse(page.validUntil) : NaN;
  if (Number.isFinite(untilMs) && untilMs <= nowMs) {
    return [
      {
        dimension: "freshness",
        code: "expired",
        text: "页面已过期（validUntil 早于当前时点），请复核有效期并更新内容",
      },
    ];
  }
  const updatedMs = Date.parse(page.updated ?? "");
  if (!Number.isFinite(updatedMs)) {
    return [
      { dimension: "freshness", code: "missing_updated", text: "补充合法的 updated 更新时间" },
    ];
  }
  const ageDays = Math.max(0, (nowMs - updatedMs) / DAY_MS);
  if (ageDays > 365) {
    return [
      {
        dimension: "freshness",
        code: "stale_year",
        text: "页面超过 365 天未更新，请复核内容时效并刷新 updated",
      },
    ];
  }
  if (ageDays > 180) {
    return [
      {
        dimension: "freshness",
        code: "stale_half_year",
        text: "页面超过 180 天未更新，请复核内容时效并刷新 updated",
      },
    ];
  }
  if (ageDays > 90) {
    return [
      {
        dimension: "freshness",
        code: "stale_90",
        text: "页面超过 90 天未更新，请复核内容时效并刷新 updated",
      },
    ];
  }
  return [];
}

function connectivityHints(
  pageId: string,
  outLinks: Map<string, Set<string>>,
  inCounts: Map<string, number>,
): Hint[] {
  const hints: Hint[] = [];
  const out = outLinks.get(pageId)?.size ?? 0;
  const inbound = inCounts.get(pageId) ?? 0;
  if (out === 0) {
    hints.push({
      dimension: "connectivity",
      code: "no_outlinks",
      text: "在正文添加 [[pageId]] 链接到相关页面",
    });
  }
  if (inbound === 0) {
    hints.push({
      dimension: "connectivity",
      code: "no_inlinks",
      text: "让相关页面通过 [[pageId]] 引用本页，提升可发现性",
    });
  }
  return hints;
}

/**
 * 计算单页质量诊断；pages 应为同知识库的页面快照（含目标页）。
 * 目标页归档、被取代或不在快照中返回 null（与质量统计排除口径一致）。
 */
export function buildPageQualityDiagnosis(
  page: QualityScorePage,
  pages: readonly QualityScorePage[],
  nowIso: string,
): KnowledgeBasePageQualityDto | null {
  if (page.archived === true || (page.supersededBy ?? "").trim() !== "") return null;
  const active = pages
    .filter((p) => !p.supersededBy && !p.archived)
    .slice()
    .sort((a, b) => (a.pageId < b.pageId ? -1 : a.pageId > b.pageId ? 1 : 0));
  if (!active.some((p) => p.pageId === page.pageId)) return null;
  const { outLinks, inCounts } = buildQualityLinkIndex(active);
  const nowMs = Date.parse(nowIso);
  const dims = computePageDimensions(page, outLinks, inCounts, nowMs);
  const score = Math.max(
    0,
    Math.min(
      100,
      QUALITY_DIMENSIONS.reduce((sum, dim) => sum + dims[dim], 0),
    ),
  );
  const weak = weakDimensions(dims);
  const candidates: Hint[] = [
    ...completenessHints(page, page.body ?? ""),
    ...traceabilityHints(page),
    ...freshnessHints(page, nowMs),
    ...connectivityHints(page.pageId, outLinks, inCounts),
  ];
  return {
    score,
    grade: gradeOf(score),
    weak,
    dimensions: QUALITY_DIMENSIONS.map((key) => ({
      key,
      score: dims[key],
      max: QUALITY_DIMENSION_MAX[key],
    })),
    hints: candidates.slice(0, MAX_PAGE_QUALITY_HINTS),
  };
}
