/**
 * 知识库页面章节规范单一来源（L0 纯函数）：通用页三节 + 技能页两节（Procedure / Verification）。
 * 职责：统一定义必需章节判定与缺失检测，供编译校验、Lint、修复提案与质量评分复用。
 * 边界：零 Node/DOM 依赖；不读写文件、不抛异常；章节按整行标题精确匹配，避免正文提及误判。
 * 质量属性：FR-82、MNT-01、REL-04。
 */
/** 所有非 daily/query 页面必需的三节（既有契约）。 */
export const PAGE_BASE_SECTIONS = [
  "## Key Facts",
  "## Related Pages",
  "## Related Sources",
] as const;

/** 技能页（type=skill）额外必需的两节：可执行步骤与验证/回退。 */
export const SKILL_EXTRA_SECTIONS = ["## Procedure", "## Verification"] as const;

/** daily/query 页面豁免固定章节（与既有校验口径一致）。 */
export const SECTION_EXEMPT_TYPES: readonly string[] = Object.freeze(["daily", "query"]);

/** 章节标题按整行精确匹配（忽略首尾空白与 CRLF）。 */
export function hasSectionHeading(body: string, heading: string): boolean {
  if (typeof body !== "string" || body.length === 0) return false;
  return body.split(/\r?\n/).some((line) => line.trim() === heading);
}

/** 根据页面类型返回必需章节列表；daily/query 返回空数组。 */
export function requiredSectionsForType(type: string | null | undefined): string[] {
  if (!type || SECTION_EXEMPT_TYPES.includes(type)) return [];
  if (type === "skill") return [...PAGE_BASE_SECTIONS, ...SKILL_EXTRA_SECTIONS];
  return [...PAGE_BASE_SECTIONS];
}

/** 返回页面正文缺失的必需章节（按规范顺序）。 */
export function missingRequiredSections(type: string | null | undefined, body: string): string[] {
  return requiredSectionsForType(type).filter((section) => !hasSectionHeading(body ?? "", section));
}
