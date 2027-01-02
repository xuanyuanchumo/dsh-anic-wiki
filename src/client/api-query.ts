/**
 * 客户端只读查询参数构造（v0.14.0 从 api.ts 拆分）。
 * 职责：把分页/筛选的 UI 调用形态转为 Host 白名单 query 参数；默认值与"未筛选"不发送。
 * 边界：纯函数，无网络/存储访问；参数校验由 Host 路由负责。
 */
import type { SearchContextFilters, UiApi } from "./api-types";
import { normalizeSearchContext } from "./search-context";

type RecallFilters = NonNullable<Parameters<UiApi["recall"]>[3]>;
type ProposalFilters = NonNullable<Parameters<UiApi["proposals"]>[3]>;
type KbFilters = NonNullable<Parameters<UiApi["kb"]>[5]>;

export function searchQueryParams(
  query: string,
  limit: number,
  kb?: string,
  sourceType?: string,
  page?: number,
  pageType?: string,
  context?: SearchContextFilters,
): Record<string, string | number | undefined> {
  const ctx = normalizeSearchContext(context);
  return {
    q: query,
    limit,
    ...(kb ? { kb } : {}),
    ...(sourceType ? { sourceType } : {}),
    ...(page && page > 1 ? { page } : {}),
    ...(pageType && pageType !== "all" ? { pageType } : {}),
    ...(ctx.language ? { language: ctx.language } : {}),
    ...(ctx.version ? { version: ctx.version } : {}),
    ...(ctx.environment ? { environment: ctx.environment } : {}),
    ...(ctx.asOf ? { asOf: ctx.asOf } : {}),
  };
}

export function recallQueryParams(
  limit: number,
  page?: number,
  filters?: RecallFilters,
): Record<string, string | number | undefined> {
  const route = filters?.route && filters.route !== "all" ? filters.route : undefined;
  const kb = filters?.kb && filters.kb !== "all" ? filters.kb : undefined;
  return {
    limit,
    ...(page && page > 1 ? { page } : {}),
    ...(route ? { route } : {}),
    ...(kb ? { kb } : {}),
  };
}

export function proposalQueryParams(
  limit: number,
  page?: number,
  filters?: ProposalFilters,
): Record<string, string | number | undefined> {
  const status = filters?.status && filters.status !== "all" ? filters.status : undefined;
  const kind = filters?.kind && filters.kind !== "all" ? filters.kind : undefined;
  const kb = filters?.kb && filters.kb !== "all" ? filters.kb : undefined;
  return {
    limit,
    ...(page && page > 1 ? { page } : {}),
    ...(status ? { status } : {}),
    ...(kind ? { kind } : {}),
    ...(kb ? { kb } : {}),
  };
}

export function kbDetailQueryParams(
  kbId: string,
  limit: number,
  page?: number,
  docPage?: number,
  filters?: KbFilters,
): Record<string, string | number | undefined> {
  return {
    kb: kbId,
    limit,
    ...(page !== undefined ? { page } : {}),
    ...(docPage !== undefined ? { docPage } : {}),
    ...(filters?.pageType ? { pageType: filters.pageType } : {}),
    ...(filters?.documentSourceType ? { docType: filters.documentSourceType } : {}),
    ...(filters?.keyword ? { q: filters.keyword } : {}),
  };
}

export function compileOverviewQueryParams(
  kbId?: string,
  page?: number,
  limit?: number,
): Record<string, string | number | undefined> {
  return {
    ...(kbId ? { kb: kbId } : {}),
    ...(page && page > 1 ? { page } : {}),
    ...(limit !== undefined ? { limit } : {}),
  };
}
