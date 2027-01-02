/**
 * 运维页面共享 DTO、类型守卫与请求校验（L0 纯函数）：提案详情、知识包管理、LLM Wiki 编译预览。
 * 职责：Host 投影与 Client 渲染共用白名单结构；校验 POST 请求体（未知键/类型/长度/条数/字符集）。
 * 边界：零 Node/DOM/engines 依赖；不访问文件/网络；不抛异常。
 * 失败模式：非法输入返回 null/失败结果；守卫拒绝不符合合约的响应对象。
 * 质量属性：FR-58、FR-59、SEC-06、COMPAT-02、MNT-01。
 */
import { isBool, isNum, isObj, isStr, isStrArray, onlyKeys } from "./dto-primitives";
import type { CompilePreviewDto, ValidationResult } from "./compile-preview-validate";
import type { SlicePaginationDto } from "./kb-dto";

export { validateCompilePreviewRequest } from "./compile-preview-validate";
export type {
  CompilePreviewDraftDto,
  CompilePreviewDto,
  CompilePreviewIssueDto,
  CompilePreviewRequestDto,
  ValidationResult,
} from "./compile-preview-validate";
export const PACK_ID_RE = /^[a-z0-9][a-z0-9._-]{2,60}$/;
export const PROPOSAL_ID_RE = /^p-[A-Za-z0-9_-]{4,64}$/;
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
  archived?: boolean;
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
  /** 来源文档分页元数据（v0.14.0；旧 Host 缺省时隐藏分页控件）。 */
  pagination?: SlicePaginationDto;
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
  if (p.archived !== undefined && !isBool(p.archived)) return false;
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
  if (v.pagination !== undefined) {
    const p = v.pagination;
    if (
      !isObj(p) ||
      !isNum(p.page) ||
      !isNum(p.pageSize) ||
      !isNum(p.total) ||
      !isNum(p.totalPages) ||
      !isBool(p.hasPrev) ||
      !isBool(p.hasNext)
    ) {
      return false;
    }
  }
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
