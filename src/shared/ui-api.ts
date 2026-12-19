/**
 * 只读 UI API 运行时守卫与查询参数解析。
 * 职责：无 Zod 的手写 type guard；校验参数边界并拼装安全相对 URL。
 * 边界：Host 与 Client 共用；不访问 Node/DOM 全局（仅 URLSearchParams 标准 API）。
 * 失败模式：非法输入返回 null，不抛异常。
 * 质量属性：SEC-06、FR-28。
 */
import { ROUTE_PREFIX, MAX_QUERY_CHARS, UI_MAX_SEARCH_RESULTS } from "../contracts/constants";
import type { ProposalDto, RecallTraceDto, SearchResultDto, StatusDto } from "./dto";

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function isStr(v: unknown): v is string {
  return typeof v === "string";
}

function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isStrArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(isStr);
}

const RECALL_ROUTES = new Set(["evidence", "wiki", "both", "none"]);
const DROPPED_PLANES = new Set(["wiki", "evidence", "both"]);
const PROPOSAL_KINDS = new Set(["chronicle", "page", "repair"]);
const PROPOSAL_STATUSES = new Set(["pending", "committed", "denied", "expired"]);
const EVIDENCE_BACKENDS = new Set(["sqlite-fts5", "memory", "unavailable"]);
const VAULT_MODES = new Set(["fs", "memory", "unavailable"]);

export function isSearchResultDto(v: unknown): v is SearchResultDto {
  if (!isObj(v) || !Array.isArray(v.items) || typeof v.truncated !== "boolean") return false;
  if (!isStrArray(v.degradedReasons)) return false;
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
      isNum(it.offsets.end),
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
    isStr(v.createdAt)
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
  if (v.lastRecall !== null && !isRecallTraceItem(v.lastRecall)) return false;
  return true;
}

export function isRecallTraceDto(v: unknown): v is RecallTraceDto {
  if (!isObj(v) || !Array.isArray(v.items)) return false;
  return v.items.every(isRecallTraceItem);
}

export function isProposalDto(v: unknown): v is ProposalDto {
  if (!isObj(v) || !Array.isArray(v.items) || typeof v.truncated !== "boolean") return false;
  if (!isStrArray(v.degraded)) return false;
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
      isStrArray(it.sources)
    );
  });
}

/** 解析正整数查询参数并夹取到 [1, max]，非法返回 fallback。 */
export function parseIntParam(raw: string | null, fallback: number, max: number): number {
  if (raw === null || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1) return fallback;
  return Math.min(n, max);
}

/** 校验检索 q：trim 后按 Unicode 码点数 1..500 字符，失败返回 null。 */
export function parseQueryParam(raw: string | null): string | null {
  if (raw === null) return null;
  const q = raw.trim();
  const len = Array.from(q).length;
  if (len < 1 || len > MAX_QUERY_CHARS) return null;
  return q;
}

/** 构造同源只读 URL（不拼接任何外部基址）。 */
export function buildUiUrl(
  prefix: string,
  route: "status" | "search" | "recall" | "proposals",
  params: Record<string, string | number | undefined> = {},
): string {
  const base = (prefix || ROUTE_PREFIX).replace(/\/+$/, "");
  const search = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== "") search.set(k, String(v));
  }
  const qs = search.toString();
  return `${base}/${route}${qs ? `?${qs}` : ""}`;
}

export function clampSearchLimit(limit: number, max = UI_MAX_SEARCH_RESULTS): number {
  if (!Number.isInteger(limit)) return 5;
  return Math.max(1, Math.min(limit, max));
}
