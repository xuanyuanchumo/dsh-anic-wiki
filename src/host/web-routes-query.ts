/**
 * 查询类 Web 路由处理（FR-28/FR-84）：GET /search、/recall、/proposals。
 * 职责：校验查询参数/分页/知识库范围并委派 services；保持旧调用签名最小参数兼容。
 * 边界：仅只读；不访问存储/网络；未知子路径返回 false 由主路由 404。
 * 失败模式：参数非法统一 400 稳定错误码；服务错误交外层统一映射。
 */
import type { ServerResponse } from "node:http";
import type { DocumentSourceType } from "../contracts/ports";
import {
  MAX_QUERY_CHARS,
  UI_MAX_PROPOSALS,
  UI_MAX_RECALL_TRACES,
  UI_MAX_SEARCH_RESULTS,
} from "../contracts/constants";
import { isDocumentSourceType } from "../shared/document-source";
import { normalizeIsoTimestamp, parseVersion, sanitizeQueryContext } from "../shared/applicability";
import { isPageType } from "../shared/page-types";
import { parseIntParam } from "../shared/ui-api";
import type {
  ProposalDto,
  RecallTraceDto,
  SearchResultDto,
  SearchWikiFilters,
} from "../shared/dto";

export interface QueryRouteServices {
  search(
    query: string,
    limit: number,
    kb?: string,
    sourceType?: DocumentSourceType,
    page?: number,
    filters?: SearchWikiFilters,
  ): Promise<SearchResultDto>;
  recall(
    limit: number,
    page?: number,
    route?: "evidence" | "wiki" | "both" | "none",
    kb?: string,
  ): Promise<RecallTraceDto>;
  proposals(
    limit: number,
    page?: number,
    filters?: { status?: string; kind?: string; kb?: string },
  ): Promise<ProposalDto>;
}

export type ParsedKnownKb = { specified: boolean; kb?: string; invalid?: boolean };
type ParseKnownKb = (raw: string) => ParsedKnownKb;
type SendJson = (
  res: ServerResponse,
  status: number,
  body: unknown,
  headOnly?: boolean,
  extraHeaders?: Record<string, string>,
) => void;

const RECALL_ROUTES = new Set(["evidence", "wiki", "both", "none"]);
const PROPOSAL_STATUSES = new Set(["pending", "committed", "denied", "expired"]);
const PROPOSAL_KINDS = new Set(["chronicle", "page", "repair"]);

/** 解析统一检索的 Wiki 过滤（v0.19.0）：pageType/asOf/language/version/environment；任一非法整体拒绝。 */
function parseWikiSearchFilters(url: URL): { filters?: SearchWikiFilters; invalid?: boolean } {
  const rawPageType = (url.searchParams.get("pageType") ?? "").trim().toLowerCase();
  if (rawPageType && rawPageType !== "all" && !isPageType(rawPageType)) return { invalid: true };
  const pageType =
    rawPageType && rawPageType !== "all" && isPageType(rawPageType) ? rawPageType : undefined;
  const rawAsOf = (url.searchParams.get("asOf") ?? "").trim();
  const asOf = rawAsOf ? normalizeIsoTimestamp(rawAsOf) : undefined;
  if (rawAsOf && !asOf) return { invalid: true };
  const rawLanguage = (url.searchParams.get("language") ?? "").trim();
  const rawVersion = (url.searchParams.get("version") ?? "").trim();
  const rawEnvironment = (url.searchParams.get("environment") ?? "").trim();
  if (
    rawLanguage.length > 32 ||
    rawVersion.length > 32 ||
    rawEnvironment.length > 32 ||
    (rawVersion !== "" && !parseVersion(rawVersion))
  ) {
    return { invalid: true };
  }
  const queryContext = sanitizeQueryContext({
    ...(rawLanguage ? { language: rawLanguage } : {}),
    ...(rawVersion ? { version: rawVersion } : {}),
    ...(rawEnvironment ? { environment: rawEnvironment } : {}),
  });
  if (
    (rawLanguage && !queryContext.language) ||
    (rawVersion && !queryContext.version) ||
    (rawEnvironment && !queryContext.environment)
  ) {
    return { invalid: true };
  }
  const filters: SearchWikiFilters = {
    ...(pageType ? { pageType } : {}),
    ...(asOf ? { asOf } : {}),
    ...(Object.keys(queryContext).length > 0 ? { queryContext } : {}),
  };
  return Object.keys(filters).length > 0 ? { filters } : {};
}

async function handleSearch(
  url: URL,
  headOnly: boolean,
  res: ServerResponse,
  services: QueryRouteServices,
  parseKnownKb: ParseKnownKb,
  sendJson: SendJson,
): Promise<boolean> {
  const rawQ = (url.searchParams.get("q") ?? "").trim();
  if (!rawQ) {
    sendJson(res, 400, { error: "missing_q" }, headOnly);
    return true;
  }
  if (Array.from(rawQ).length > MAX_QUERY_CHARS) {
    sendJson(res, 400, { error: "q_too_long" }, headOnly);
    return true;
  }
  const limit = parseIntParam(url.searchParams.get("limit"), 5, UI_MAX_SEARCH_RESULTS);
  const parsedKb = parseKnownKb(url.searchParams.get("kb") ?? "");
  if (parsedKb.invalid) {
    sendJson(res, 400, { error: "unknown_kb" }, headOnly);
    return true;
  }
  const rawSourceType = (url.searchParams.get("sourceType") ?? "").trim().toLowerCase();
  if (rawSourceType && rawSourceType !== "all" && !isDocumentSourceType(rawSourceType)) {
    sendJson(res, 400, { error: "invalid_source_type" }, headOnly);
    return true;
  }
  const sourceType =
    rawSourceType && rawSourceType !== "all" ? (rawSourceType as DocumentSourceType) : undefined;
  const { filters, invalid } = parseWikiSearchFilters(url);
  if (invalid) {
    sendJson(res, 400, { error: "invalid_filter" }, headOnly);
    return true;
  }
  const pageParam = url.searchParams.get("page");
  const page = parseIntParam(pageParam, 1, 9999);
  const result =
    pageParam === null
      ? filters
        ? await services.search(rawQ, limit, parsedKb.kb, sourceType, undefined, filters)
        : await services.search(rawQ, limit, parsedKb.kb, sourceType)
      : filters
        ? await services.search(rawQ, limit, parsedKb.kb, sourceType, page, filters)
        : await services.search(rawQ, limit, parsedKb.kb, sourceType, page);
  sendJson(res, 200, result, headOnly);
  return true;
}

async function handleRecall(
  url: URL,
  headOnly: boolean,
  res: ServerResponse,
  services: QueryRouteServices,
  parseKnownKb: ParseKnownKb,
  sendJson: SendJson,
): Promise<boolean> {
  const limit = parseIntParam(url.searchParams.get("limit"), 5, UI_MAX_RECALL_TRACES);
  const page = parseIntParam(url.searchParams.get("page"), 1, 9999);
  const rawRoute = (url.searchParams.get("route") ?? "").trim().toLowerCase();
  if (rawRoute && rawRoute !== "all" && !RECALL_ROUTES.has(rawRoute)) {
    sendJson(res, 400, { error: "invalid_route" }, headOnly);
    return true;
  }
  const route =
    rawRoute && rawRoute !== "all"
      ? (rawRoute as "evidence" | "wiki" | "both" | "none")
      : undefined;
  const parsedKb = parseKnownKb(url.searchParams.get("kb") ?? "");
  if (parsedKb.invalid) {
    sendJson(res, 400, { error: "unknown_kb" }, headOnly);
    return true;
  }
  if (page === 1 && !route && !parsedKb.kb) {
    sendJson(res, 200, await services.recall(limit), headOnly);
  } else {
    sendJson(res, 200, await services.recall(limit, page, route, parsedKb.kb), headOnly);
  }
  return true;
}

async function handleProposals(
  url: URL,
  headOnly: boolean,
  res: ServerResponse,
  services: QueryRouteServices,
  parseKnownKb: ParseKnownKb,
  sendJson: SendJson,
): Promise<boolean> {
  const limit = parseIntParam(url.searchParams.get("limit"), 20, UI_MAX_PROPOSALS);
  const page = parseIntParam(url.searchParams.get("page"), 1, 9999);
  const rawStatus = (url.searchParams.get("status") ?? "").trim().toLowerCase();
  const rawKind = (url.searchParams.get("kind") ?? "").trim().toLowerCase();
  if (rawStatus && rawStatus !== "all" && !PROPOSAL_STATUSES.has(rawStatus)) {
    sendJson(res, 400, { error: "invalid_filter" }, headOnly);
    return true;
  }
  if (rawKind && rawKind !== "all" && !PROPOSAL_KINDS.has(rawKind)) {
    sendJson(res, 400, { error: "invalid_filter" }, headOnly);
    return true;
  }
  const parsedKb = parseKnownKb(url.searchParams.get("kb") ?? "");
  if (parsedKb.invalid) {
    sendJson(res, 400, { error: "unknown_kb" }, headOnly);
    return true;
  }
  const filters = {
    ...(rawStatus && rawStatus !== "all" ? { status: rawStatus } : {}),
    ...(rawKind && rawKind !== "all" ? { kind: rawKind } : {}),
    ...(parsedKb.kb ? { kb: parsedKb.kb } : {}),
  };
  if (page === 1 && Object.keys(filters).length === 0) {
    sendJson(res, 200, await services.proposals(limit), headOnly);
  } else {
    sendJson(res, 200, await services.proposals(limit, page, filters), headOnly);
  }
  return true;
}

export async function handleQueryGetRoute(args: {
  sub: string;
  url: URL;
  headOnly: boolean;
  res: ServerResponse;
  services: QueryRouteServices;
  parseKnownKb: ParseKnownKb;
  sendJson: SendJson;
}): Promise<boolean> {
  const { sub, url, headOnly, res, services, parseKnownKb, sendJson } = args;
  if (sub === "/search") {
    return handleSearch(url, headOnly, res, services, parseKnownKb, sendJson);
  }
  if (sub === "/recall") {
    return handleRecall(url, headOnly, res, services, parseKnownKb, sendJson);
  }
  if (sub === "/proposals") {
    return handleProposals(url, headOnly, res, services, parseKnownKb, sendJson);
  }
  return false;
}
