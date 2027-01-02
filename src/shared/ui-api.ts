/**
 * 只读 UI API 运行时守卫与查询参数解析。
 * 职责：无 Zod 的手写 type guard；校验参数边界并拼装安全相对 URL。
 * 边界：Host 与 Client 共用；不访问 Node/DOM 全局（仅 URLSearchParams 标准 API）。
 * 失败模式：非法输入返回 null，不抛异常。
 * 质量属性：SEC-06、FR-28。
 */
import {
  ROUTE_PREFIX,
  MAX_QUERY_CHARS,
  UI_MAX_REFRESH_INTERVAL_MS,
  UI_MAX_SEARCH_RESULTS,
  UI_MIN_REFRESH_INTERVAL_MS,
} from "../contracts/constants";
import { UI_ROUTES } from "./dto";
import type { ProposalDto, RecallTraceDto, SearchResultDto, StatusDto, UiRoute } from "./dto";
import { isKbSummary, isSlicePaginationDto } from "./console-guards";
import { isNum, isObj, isStr, isStrArray } from "./guards-core";

export {
  isFeedbackListDto,
  isFeedbackResultDto,
  isHealthOverviewDto,
  isKnowledgeBaseDetailDto,
  isKnowledgeBaseDocumentDetailDto,
  isKnowledgeBasePageDetailDto,
  isModelSwitchResultDto,
  isSettingsDto,
  isSlicePaginationDto,
} from "./console-guards";
export { isKnowledgeBaseStudyResultDto } from "./kb-study";

const RECALL_ROUTES = new Set(["evidence", "wiki", "both", "none"]);
const DROPPED_PLANES = new Set(["wiki", "evidence", "both"]);
const PROPOSAL_KINDS = new Set(["chronicle", "page", "repair"]);
const PROPOSAL_STATUSES = new Set(["pending", "committed", "denied", "expired"]);
const EVIDENCE_BACKENDS = new Set(["sqlite-fts5", "memory", "unavailable"]);
const VAULT_MODES = new Set(["fs", "memory", "unavailable"]);
const PAGE_TYPES = new Set([
  "entity",
  "concept",
  "comparison",
  "skill",
  "project",
  "daily",
  "query",
  "other",
]);

function isSearchPagination(v: unknown): boolean {
  return (
    isObj(v) &&
    isNum(v.page) &&
    Number.isInteger(v.page) &&
    v.page >= 1 &&
    isNum(v.pageSize) &&
    Number.isInteger(v.pageSize) &&
    v.pageSize >= 1 &&
    typeof v.hasPrev === "boolean" &&
    typeof v.hasNext === "boolean"
  );
}

export function isSearchResultDto(v: unknown): v is SearchResultDto {
  if (!isObj(v) || !Array.isArray(v.items) || typeof v.truncated !== "boolean") return false;
  if (!isStrArray(v.degradedReasons)) return false;
  if (v.wikiTotal !== undefined && (!isNum(v.wikiTotal) || v.wikiTotal < 0)) return false;
  if (v.wikiAsOf !== undefined && !isStr(v.wikiAsOf)) return false;
  if (v.wikiIneligiblePageIds !== undefined && !isStrArray(v.wikiIneligiblePageIds)) return false;
  if (v.wikiQueryContext !== undefined) {
    const ctx = v.wikiQueryContext;
    if (
      !isObj(ctx) ||
      (ctx.language !== undefined && !isStr(ctx.language)) ||
      (ctx.version !== undefined && !isStr(ctx.version)) ||
      (ctx.environment !== undefined && !isStr(ctx.environment))
    ) {
      return false;
    }
  }
  if (v.pagination !== undefined && !isSearchPagination(v.pagination)) return false;
  if (v.wikiItems !== undefined) {
    if (!Array.isArray(v.wikiItems)) return false;
    if (
      !v.wikiItems.every(
        (it) =>
          isObj(it) &&
          isStr(it.pageId) &&
          isStr(it.title) &&
          isStr(it.type) &&
          PAGE_TYPES.has(it.type) &&
          isStr(it.summary) &&
          isNum(it.score) &&
          (it.kbId === undefined || isStr(it.kbId)) &&
          (it.appliesTo === undefined || isObj(it.appliesTo)) &&
          (it.applicabilityMismatch === undefined ||
            typeof it.applicabilityMismatch === "boolean") &&
          (it.applicabilityReasons === undefined || isStrArray(it.applicabilityReasons)),
      )
    ) {
      return false;
    }
  }
  return v.items.every(
    (it) =>
      isObj(it) &&
      isStr(it.docId) &&
      isNum(it.chunkId) &&
      isStr(it.headingPath) &&
      isStr(it.snippet) &&
      isNum(it.score) &&
      isObj(it.offsets) &&
      isNum(it.offsets.start) &&
      isNum(it.offsets.end) &&
      (it.kbId === undefined || isStr(it.kbId)),
  );
}

function isRecallTraceItem(v: unknown): v is RecallTraceDto["items"][number] {
  if (!isObj(v)) return false;
  const planes = v.droppedPlanes;
  return (
    isStr(v.traceId) &&
    isStr(v.sessionHash) &&
    isNum(v.turn) &&
    isStr(v.route) &&
    RECALL_ROUTES.has(v.route) &&
    isStr(v.reason) &&
    isNum(v.latencyMs) &&
    isObj(v.tokens) &&
    isNum(v.tokens.evidence) &&
    isNum(v.tokens.wiki) &&
    isNum(v.tokens.total) &&
    isStrArray(v.droppedIds) &&
    (planes === undefined || planes === null || (isStr(planes) && DROPPED_PLANES.has(planes))) &&
    typeof v.degraded === "boolean" &&
    isStr(v.createdAt) &&
    (v.kbScope === undefined || isStrArray(v.kbScope)) &&
    (v.injectedPages === undefined ||
      (Array.isArray(v.injectedPages) &&
        v.injectedPages.every(
          (p) => isObj(p) && isStr(p.pageId) && (p.kbId === undefined || isStr(p.kbId)),
        ))) &&
    (v.injectedEvidence === undefined ||
      (Array.isArray(v.injectedEvidence) &&
        v.injectedEvidence.every(
          (e) =>
            isObj(e) &&
            isStr(e.docId) &&
            isNum(e.chunkId) &&
            (e.kbId === undefined || isStr(e.kbId)),
        )))
  );
}

export function isStatusDto(v: unknown): v is StatusDto {
  if (
    !isObj(v) ||
    !isStr(v.version) ||
    !isObj(v.host) ||
    !isObj(v.evidence) ||
    !isObj(v.compilation) ||
    !isObj(v.observability) ||
    !isObj(v.tools) ||
    !isObj(v.ui) ||
    !isStrArray(v.degraded)
  )
    return false;
  const host = v.host;
  if (!isStr(host.version) || !isObj(host.caps) || !isStrArray(host.degraded)) return false;
  const caps = host.caps;
  if (!isNum(caps.available) || !isNum(caps.total) || !isStrArray(caps.missing)) return false;
  const evidence = v.evidence;
  if (
    !isStr(evidence.backend) ||
    !EVIDENCE_BACKENDS.has(evidence.backend) ||
    !isNum(evidence.documents) ||
    !isNum(evidence.chunks)
  )
    return false;
  const compilation = v.compilation;
  if (
    !isStr(compilation.vault) ||
    !VAULT_MODES.has(compilation.vault) ||
    !isNum(compilation.pages) ||
    !isNum(compilation.proposalsPending)
  )
    return false;
  const observability = v.observability;
  if (typeof observability.enabled !== "boolean" || !isNum(observability.retentionDays))
    return false;
  const tools = v.tools;
  if (!isNum(tools.registered) || !isNum(tools.failed)) return false;
  const ui = v.ui;
  if (typeof ui.enabled !== "boolean" || !isStr(ui.reason)) return false;
  if (v.knowledgeBases !== undefined) {
    if (!Array.isArray(v.knowledgeBases) || !v.knowledgeBases.every(isKbSummary)) return false;
  }
  if (v.lastRecall !== null && !isRecallTraceItem(v.lastRecall)) return false;
  return true;
}

export function isRecallTraceDto(v: unknown): v is RecallTraceDto {
  if (!isObj(v) || !Array.isArray(v.items)) return false;
  if (v.pagination !== undefined && !isSlicePaginationDto(v.pagination)) return false;
  return v.items.every(isRecallTraceItem);
}

export function isProposalDto(v: unknown): v is ProposalDto {
  if (!isObj(v) || !Array.isArray(v.items) || typeof v.truncated !== "boolean") return false;
  if (!isStrArray(v.degraded)) return false;
  if (v.pagination !== undefined && !isSlicePaginationDto(v.pagination)) return false;
  return v.items.every((it) => {
    if (!isObj(it)) return false;
    return (
      isStr(it.proposalId) &&
      isStr(it.kind) &&
      PROPOSAL_KINDS.has(it.kind) &&
      isStr(it.targetPageId) &&
      isStr(it.origin) &&
      isStr(it.status) &&
      PROPOSAL_STATUSES.has(it.status) &&
      isStr(it.summary) &&
      isStr(it.createdAt) &&
      isStrArray(it.sources) &&
      (it.kbId === undefined || isStr(it.kbId))
    );
  });
}

/**
 * 归一化同源相对路由前缀：仅接受以单个 / 开头的非空段路径（禁止 // 协议相对、查询/片段与点段）。
 * 合法返回去掉首尾空白和尾斜杠后的值；非法返回 undefined。
 */
export function normalizeRoutePrefix(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!/^\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i.test(trimmed)) return undefined;
  return trimmed;
}

/** UI 刷新间隔合法值：0（禁用轮询）或 [UI_MIN_REFRESH_INTERVAL_MS, UI_MAX_REFRESH_INTERVAL_MS] 内整数。 */
export function isValidRefreshIntervalMs(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    (value === 0 || (value >= UI_MIN_REFRESH_INTERVAL_MS && value <= UI_MAX_REFRESH_INTERVAL_MS))
  );
}

/** UI 检索引擎上限合法值：1..UI_MAX_SEARCH_RESULTS 内整数。 */
export function isValidMaxSearchResults(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= UI_MAX_SEARCH_RESULTS
  );
}

/** 解析正整数查询参数（仅十进制数字）并夹取到 [1, max]，非法返回 fallback。 */
export function parseIntParam(raw: string | null, fallback: number, max: number): number {
  if (raw === null) return fallback;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(n, Math.max(1, Math.floor(max)));
}

/** 校验检索 q：trim 后按 Unicode 码点数 1..500 字符，失败返回 null。 */
export function parseQueryParam(raw: string | null): string | null {
  if (raw === null) return null;
  const q = raw.trim();
  const len = Array.from(q).length;
  if (len < 1 || len > MAX_QUERY_CHARS) return null;
  return q;
}

/** 构造同源 URL（不拼接任何外部基址）；读取与写入共用相对路径前缀。 */
export function buildUiUrl(
  prefix: string,
  route: UiRoute,
  params: Record<string, string | number | undefined> = {},
): string {
  const base = normalizeRoutePrefix(prefix) ?? ROUTE_PREFIX;
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") search.set(k, String(v));
  }
  const qs = search.toString();
  return `${base}${UI_ROUTES[route]}${qs ? `?${qs}` : ""}`;
}

/** 构造同源 URL（运维扩展子路径，如 /proposal、/packs、/compile/preview）；仅接受安全相对路径。 */
export function buildSubUiUrl(
  prefix: string,
  subPath: string,
  params: Record<string, string | number | undefined> = {},
): string {
  const base = normalizeRoutePrefix(prefix) ?? ROUTE_PREFIX;
  if (!/^\/[a-z0-9][a-z0-9/_-]*$/i.test(subPath) || subPath.includes("//")) {
    throw new Error("invalid sub path");
  }
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") search.set(k, String(v));
  }
  const qs = search.toString();
  return `${base}${subPath}${qs ? `?${qs}` : ""}`;
}

export function clampSearchLimit(limit: number, max = UI_MAX_SEARCH_RESULTS): number {
  const ceiling = isValidMaxSearchResults(max) ? max : UI_MAX_SEARCH_RESULTS;
  if (!Number.isInteger(limit)) return Math.min(5, ceiling);
  return Math.max(1, Math.min(limit, ceiling));
}
