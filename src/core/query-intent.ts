/**
 * 查询意图轻量启发式（L1 纯函数）：识别“如何做/步骤/排查/清单/最佳实践”类程序性查询。
 * 职责：为 Wiki 检索中的技能（skill）页类型提供定向加权，不改变意图路由 score 与预算。
 * 边界：纯正则，不使用 LLM；仅用于排序加权，不作为权限或写入依据。
 * 失败模式：非字符串/空串返回 false。
 * 质量属性：FR-80、UP-04、REL-04。
 */
const PROCEDURAL_QUERY_RE =
  /如何|怎么|怎样|步骤|流程|排查|检查清单|清单|最佳实践|实践指南|操作指南|使用指南|配置指南|用法|做法|技巧|方法|how\s+to|steps?|checklist|troubleshoot|best\s+practices?|guide|recipe/i;

export function isProceduralQuery(query: string): boolean {
  return typeof query === "string" && PROCEDURAL_QUERY_RE.test(query);
}
