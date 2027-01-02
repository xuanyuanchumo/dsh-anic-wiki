/**
 * Wiki 检索过滤参数校验（FR-92）：awiki_search 与 awiki_memory_search 共用同一口径。
 * 职责：校验 pageType/type、asOf、version 并规范化显式查询上下文；非法输入抛 AW_BAD_REQUEST。
 * 边界：只解析已传入的工具参数，不推断、不读取存储；pageType 过滤与 asOf/上下文语义由 searchWikiPages 执行。
 * 失败模式：类型/asOf/版本非法时抛 DomainError；上下文非法片段由 sanitizeQueryContext 保守丢弃。
 * 质量属性：FR-92、MNT-01、REL-05。
 */
import { DomainError } from "../contracts/errors";
import {
  normalizeIsoTimestamp,
  parseVersion,
  sanitizeQueryContext,
  type QueryContext,
} from "../shared/applicability";
import { isPageType, PAGE_TYPES, type PageTypeDto } from "../shared/page-types";
import { optStr } from "./validate";

export interface WikiSearchFilters {
  pageType?: PageTypeDto;
  asOf?: string;
  queryContext: QueryContext;
}

/** 解析 type（memory_search）或 pageType（search）及 asOf/上下文过滤；错误文案保持一致。 */
export function parseWikiSearchFilters(
  args: Record<string, unknown>,
  typeKey: "type" | "pageType",
): WikiSearchFilters {
  const rawType = optStr(args, typeKey, 20);
  if (rawType !== undefined && !isPageType(rawType)) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      `未知页面类型：${rawType}`,
      `可选值：${PAGE_TYPES.join("、")}`,
    );
  }
  const rawAsOf = optStr(args, "asOf", 40);
  const asOf = rawAsOf !== undefined ? normalizeIsoTimestamp(rawAsOf) : undefined;
  if (rawAsOf !== undefined && !asOf) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      "asOf 非合法 ISO 日期/时间",
      "使用如 2026-01-01 或 2026-01-01T00:00:00Z 的时点",
    );
  }
  const rawVersion = optStr(args, "version", 32);
  if (rawVersion !== undefined && !parseVersion(rawVersion)) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      "version 非合法数字版本",
      "使用 17、21.0 或 21.0.1 这类 1–4 段数字版本",
    );
  }
  const queryContext = sanitizeQueryContext({
    language: optStr(args, "language", 32),
    version: rawVersion,
    environment: optStr(args, "environment", 32),
  });
  return {
    ...(rawType !== undefined ? { pageType: rawType } : {}),
    ...(asOf ? { asOf } : {}),
    queryContext,
  };
}
