/**
 * 运维页面共享 DTO、类型守卫与请求校验（L0 纯函数）：提案详情、知识包管理、LLM Wiki 编译预览。
 * 职责：Host 投影与 Client 渲染共用白名单结构；校验 POST 请求体（未知键/类型/长度/条数/字符集）。
 * 边界：零 Node/DOM/engines 依赖；不访问文件/网络；不抛异常。
 * 失败模式：非法输入返回 null/失败结果；守卫拒绝不符合合约的响应对象。
 * 质量属性：FR-58、FR-59、SEC-06、COMPAT-02、MNT-01。
 */
export const PACK_ID_RE = /^[a-z0-9][a-z0-9._-]{2,60}$/;
export const PROPOSAL_ID_RE = /^p-[A-Za-z0-9_-]{4,64}$/;
const KB_ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
const DOC_ID_RE = /^[a-z0-9][a-z0-9_-]{2,127}$/;
const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
// eslint-disable-next-line no-control-regex -- 有意拒绝控制字符
const CONTROL_RE = /[\u0000-\u001f\u007f]/;
const PACK_ACTIONS = new Set(["enable", "disable", "reimport"]);
const PACK_SOURCES = new Set(["local-dir", "git", "release-asset"]);
const PACK_STATUSES = new Set(["ok", "failed", "disabled", "pending"]);
const PROPOSAL_KINDS = new Set(["chronicle", "page", "repair"]);
const PROPOSAL_STATUSES = new Set(["pending", "committed", "denied", "expired"]);
const PATCH_OPERATIONS = new Set(["create", "update", "append"]);

export interface ProposalDetailPatchDto {
  operation: "create" | "update" | "append";
  title: string;
  type: string;
  summary: string;
  bodyPreview: string;
  bodyTruncated: boolean;
  tags: string[];
  aliases: string[];
  sources: string[];
  kbId?: string;
  validFrom?: string;
  validUntil?: string;
  supersededBy?: string;
}

export interface ProposalDetailDto {
  proposalId: string;
  kind: "chronicle" | "page" | "repair";
  status: "pending" | "committed" | "denied" | "expired";
  origin: string;
  targetPageId: string;
  kbId?: string;
  summary: string;
  createdAt: string;
  expiresAt: string;
  expired: boolean;
  daysRemaining: number;
  baseSha256: string | null;
  sources: string[];
  targetPageExists: boolean;
  patch: ProposalDetailPatchDto;
  degraded: string[];
}

export interface PackInfoDto {
  id: string;
  version?: string;
  source: "local-dir" | "git" | "release-asset";
  configuredEnabled: boolean;
  enabled: boolean;
  overridden: boolean;
  status: "ok" | "failed" | "disabled" | "pending";
  entries: number;
  imported: number;
  replaced: number;
  unchanged: number;
  failed: number;
  reason?: string;
}

export interface PackAuditDto {
  ts: string;
  action: "enable" | "disable" | "reimport";
  packId: string;
  ok: boolean;
  detail?: string;
}

export interface PacksDto {
  packs: PackInfoDto[];
  audit: PackAuditDto[];
  degraded: string[];
}

export interface PackActionRequestDto {
  action: "enable" | "disable" | "reimport";
  packId: string;
}

export interface CompileDocumentOptionDto {
  docId: string;
  title: string;
  kbId: string;
  sourceType: string;
  chunkCount: number;
}

export interface CompileRecentProposalDto {
  proposalId: string;
  targetPageId: string;
  status: string;
  summary: string;
  createdAt: string;
}

export interface CompileOverviewDto {
  kbId: string;
  llmEnabled: boolean;
  documents: CompileDocumentOptionDto[];
  truncated: boolean;
  recentProposals: CompileRecentProposalDto[];
  errorBookOpen: number;
  degraded: string[];
}

export interface CompilePreviewRequestDto {
  kb?: string;
  docId?: string;
  chunkIds?: number[];
  summary?: string;
  title?: string;
  type?: string;
  tags?: string[];
  aliases?: string[];
  relatedPageIds?: string[];
}

export interface CompilePreviewDraftDto {
  pageId: string;
  title: string;
  type: string;
  summary: string;
  bodyPreview: string;
  bodyTruncated: boolean;
  tags: string[];
  aliases: string[];
  relatedPageIds: string[];
  sources: string[];
}

export interface CompilePreviewIssueDto {
  errorType: string;
  pageId: string;
  detail: string;
}

export interface CompilePreviewDto {
  ok: boolean;
  draft: CompilePreviewDraftDto | null;
  errors: CompilePreviewIssueDto[];
  degraded: string[];
}

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function isStr(v: unknown): v is string {
  return typeof v === "string";
}
function isNum(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}
function isBool(v: unknown): v is boolean {
  return typeof v === "boolean";
}
function isStrArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every(isStr);
}
function onlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(obj).every((k) => allowed.includes(k));
}
function isValidText(v: unknown, min: number, max: number): v is string {
  if (!isStr(v) || CONTROL_RE.test(v)) return false;
  const len = Array.from(v.trim()).length;
  return len >= min && len <= max;
}
function isOptionalStringList(v: unknown, maxItems: number, maxLen: number): boolean {
  if (v === undefined) return true;
  if (!Array.isArray(v) || v.length > maxItems) return false;
  return v.every(
    (item) => isStr(item) && Array.from(item.trim()).length <= maxLen && !CONTROL_RE.test(item),
  );
}

export function isValidProposalIdParam(raw: string): boolean {
  return PROPOSAL_ID_RE.test(raw.trim());
}

export function isProposalDetailDto(v: unknown): v is ProposalDetailDto {
  if (!isObj(v) || !isStr(v.proposalId) || !isStr(v.kind) || !isStr(v.status)) return false;
  if (!PROPOSAL_KINDS.has(v.kind) || !PROPOSAL_STATUSES.has(v.status)) return false;
  if (!isStr(v.origin) || !isStr(v.targetPageId) || !isStr(v.summary)) return false;
  if (!isStr(v.createdAt) || !isStr(v.expiresAt) || !isStr(v.summary)) return false;
  if (!isBool(v.expired) || !isNum(v.daysRemaining) || !isBool(v.targetPageExists)) return false;
  if (!(v.baseSha256 === null || isStr(v.baseSha256))) return false;
  if (!isStrArray(v.sources) || !isStrArray(v.degraded)) return false;
  if (v.kbId !== undefined && !isStr(v.kbId)) return false;
  const p = v.patch;
  if (!isObj(p) || !isStr(p.operation) || !PATCH_OPERATIONS.has(p.operation)) return false;
  if (!isStr(p.title) || !isStr(p.type) || !isStr(p.summary) || !isStr(p.bodyPreview)) return false;
  if (
    !isBool(p.bodyTruncated) ||
    !isStrArray(p.tags) ||
    !isStrArray(p.aliases) ||
    !isStrArray(p.sources)
  ) {
    return false;
  }
  if (p.kbId !== undefined && !isStr(p.kbId)) return false;
  if (p.validFrom !== undefined && !isStr(p.validFrom)) return false;
  if (p.validUntil !== undefined && !isStr(p.validUntil)) return false;
  if (p.supersededBy !== undefined && !isStr(p.supersededBy)) return false;
  return true;
}

export function isPackInfoDto(v: unknown): v is PackInfoDto {
  if (!isObj(v) || !isStr(v.id) || !isStr(v.source) || !PACK_SOURCES.has(v.source)) return false;
  if (!isStr(v.status) || !PACK_STATUSES.has(v.status)) return false;
  if (!isBool(v.configuredEnabled) || !isBool(v.enabled) || !isBool(v.overridden)) return false;
  if (!isNum(v.entries) || !isNum(v.imported) || !isNum(v.replaced)) return false;
  if (!isNum(v.unchanged) || !isNum(v.failed)) return false;
  if (v.version !== undefined && !isStr(v.version)) return false;
  if (v.reason !== undefined && !isStr(v.reason)) return false;
  return true;
}

export function isPackAuditDto(v: unknown): v is PackAuditDto {
  return (
    isObj(v) &&
    isStr(v.ts) &&
    isStr(v.action) &&
    PACK_ACTIONS.has(v.action) &&
    isStr(v.packId) &&
    isBool(v.ok) &&
    (v.detail === undefined || isStr(v.detail))
  );
}

export function isPacksDto(v: unknown): v is PacksDto {
  return (
    isObj(v) &&
    Array.isArray(v.packs) &&
    v.packs.every(isPackInfoDto) &&
    Array.isArray(v.audit) &&
    v.audit.every(isPackAuditDto) &&
    isStrArray(v.degraded)
  );
}

export interface ValidationResult<T> {
  ok: boolean;
  value?: T;
}
export type PackActionValidation = ValidationResult<PackActionRequestDto> & {
  value?: PackActionRequestDto;
};

export function validatePackActionRequest(raw: unknown): ValidationResult<PackActionRequestDto> {
  if (!isObj(raw) || !onlyKeys(raw, ["action", "packId"])) return { ok: false };
  if (!isStr(raw.action) || !PACK_ACTIONS.has(raw.action)) return { ok: false };
  if (!isStr(raw.packId) || !PACK_ID_RE.test(raw.packId)) return { ok: false };
  return {
    ok: true,
    value: { action: raw.action as PackActionRequestDto["action"], packId: raw.packId },
  };
}

export function isCompileOverviewDto(v: unknown): v is CompileOverviewDto {
  if (!isObj(v) || !isStr(v.kbId) || !isBool(v.llmEnabled) || !isBool(v.truncated)) return false;
  if (!isNum(v.errorBookOpen) || !isStrArray(v.degraded)) return false;
  if (!Array.isArray(v.documents)) return false;
  for (const d of v.documents) {
    if (!isObj(d) || !isStr(d.docId) || !isStr(d.title) || !isStr(d.kbId)) return false;
    if (!isStr(d.sourceType) || !isNum(d.chunkCount)) return false;
  }
  if (!Array.isArray(v.recentProposals)) return false;
  return v.recentProposals.every(
    (p) =>
      isObj(p) &&
      isStr(p.proposalId) &&
      isStr(p.targetPageId) &&
      isStr(p.status) &&
      isStr(p.summary) &&
      isStr(p.createdAt),
  );
}

export function isCompilePreviewDto(v: unknown): v is CompilePreviewDto {
  if (!isObj(v) || !isBool(v.ok) || !isStrArray(v.degraded)) return false;
  if (!Array.isArray(v.errors)) return false;
  const errorsOk = v.errors.every(
    (e) => isObj(e) && isStr(e.errorType) && isStr(e.pageId) && isStr(e.detail),
  );
  if (!errorsOk) return false;
  if (v.draft === null) return true;
  const d = v.draft;
  if (!isObj(d) || !isStr(d.pageId) || !isStr(d.title) || !isStr(d.type) || !isStr(d.summary)) {
    return false;
  }
  if (!isStr(d.bodyPreview) || !isBool(d.bodyTruncated)) return false;
  return (
    isStrArray(d.tags) &&
    isStrArray(d.aliases) &&
    isStrArray(d.relatedPageIds) &&
    isStrArray(d.sources)
  );
}

/** 校验编译预览请求：docId/summary 至少一项；chunkIds 仅与 docId 同用；未知键一律拒绝。 */
export function validateCompilePreviewRequest(
  raw: unknown,
): ValidationResult<CompilePreviewRequestDto> {
  if (!isObj(raw)) return { ok: false };
  const allowed = [
    "kb",
    "docId",
    "chunkIds",
    "summary",
    "title",
    "type",
    "tags",
    "aliases",
    "relatedPageIds",
  ] as const;
  if (!onlyKeys(raw, allowed)) return { ok: false };
  const value: CompilePreviewRequestDto = {};
  if (raw.kb !== undefined) {
    if (!isStr(raw.kb) || !KB_ID_RE.test(raw.kb.trim())) return { ok: false };
    value.kb = raw.kb.trim();
  }
  if (raw.docId !== undefined) {
    if (!isStr(raw.docId) || !DOC_ID_RE.test(raw.docId.trim())) return { ok: false };
    value.docId = raw.docId.trim();
  }
  if (raw.chunkIds !== undefined) {
    if (!Array.isArray(raw.chunkIds) || raw.chunkIds.length < 1 || raw.chunkIds.length > 12) {
      return { ok: false };
    }
    const ids: number[] = [];
    for (const id of raw.chunkIds) {
      if (!isNum(id) || !Number.isInteger(id) || id < 0 || id > 999_999_999) return { ok: false };
      if (!ids.includes(id)) ids.push(id);
    }
    value.chunkIds = ids;
  }
  if (value.chunkIds && !value.docId) return { ok: false };
  if (raw.summary !== undefined) {
    if (!isValidText(raw.summary, 1, 4000)) return { ok: false };
    value.summary = raw.summary.trim();
  }
  if (!value.docId && !value.summary) return { ok: false };
  if (raw.title !== undefined) {
    if (!isValidText(raw.title, 1, 80)) return { ok: false };
    value.title = raw.title.trim();
  }
  if (raw.type !== undefined) {
    if (!isStr(raw.type) || !/^[a-z][a-z0-9_-]{0,31}$/.test(raw.type)) return { ok: false };
    value.type = raw.type;
  }
  if (!isOptionalStringList(raw.tags, 20, 80)) return { ok: false };
  if (raw.tags !== undefined)
    value.tags = (raw.tags as string[]).map((s) => s.trim()).filter(Boolean);
  if (!isOptionalStringList(raw.aliases, 20, 80)) return { ok: false };
  if (raw.aliases !== undefined) {
    value.aliases = (raw.aliases as string[]).map((s) => s.trim()).filter(Boolean);
  }
  if (!isOptionalStringList(raw.relatedPageIds, 5, 64)) return { ok: false };
  if (raw.relatedPageIds !== undefined) {
    const ids = (raw.relatedPageIds as string[]).map((s) => s.trim());
    if (ids.some((id) => id !== "" && !PAGE_ID_RE.test(id))) return { ok: false };
    value.relatedPageIds = ids.filter(Boolean);
  }
  return { ok: true, value };
}
