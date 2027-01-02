/**
 * 提案磁盘记录校验与白名单投影（L0 纯函数，供 awiki_proposal 与工作台展开共用）。
 * 职责：校验 ProposalRecord 字段/类型/边界与 kbId 一致性，仅返回白名单字段，拒绝原型污染附加键。
 * 边界：不访问存储/时钟/日志；不抛异常，以结果对象返回失败原因。
 * 质量属性：FR-58、FR-66、SEC-04、SEC-06、MNT-01。
 */
import { MAX_PAGE_BYTES } from "../contracts/constants";
import type { PagePatch, ProposalRecord } from "../contracts/ports";
import { validateAppliesTo, type AppliesTo } from "./applicability";
import { PROPOSAL_ID_RE } from "./ops-dto";
import { isPageType } from "./page-types";

const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
const KB_ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const KINDS = new Set<ProposalRecord["kind"]>(["chronicle", "page", "repair"]);
const ORIGINS = new Set<ProposalRecord["origin"]>([
  "capture",
  "memory_save",
  "compile",
  "lint",
  "session_review",
  "lifecycle",
]);
const STATUSES = new Set<ProposalRecord["status"]>(["pending", "committed", "denied", "expired"]);
const OPERATIONS = new Set<PagePatch["operation"]>(["create", "update", "append"]);

export type ProposalRecordParseResult =
  | { ok: true; record: ProposalRecord }
  | { ok: false; detail: string };

function fail(detail: string): ProposalRecordParseResult {
  return { ok: false, detail };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isBoundedString(value: unknown, min: number, max: number): value is string {
  return typeof value === "string" && value.length >= min && value.length <= max;
}

function isStringArray(value: unknown, maxItems = 200, maxLen = 1024): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= maxItems &&
    value.every((item) => typeof item === "string" && item.length <= maxLen)
  );
}

function parseOptionalKbId(
  obj: Record<string, unknown>,
): ProposalRecordParseResult | string | undefined {
  if (obj.kbId === undefined) return undefined;
  if (typeof obj.kbId !== "string" || !KB_ID_RE.test(obj.kbId)) {
    return fail("kbId 非法");
  }
  return obj.kbId;
}

function parseOptionalString(
  obj: Record<string, unknown>,
  key: string,
  max: number,
): ProposalRecordParseResult | string | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max) return fail(`${key} 非法`);
  return value;
}

/** 校验并投影磁盘 JSON 为白名单 ProposalRecord；proposalId 必须与文件主名一致。 */
export function parseProposalRecord(raw: unknown, proposalId: string): ProposalRecordParseResult {
  if (!PROPOSAL_ID_RE.test(proposalId)) return fail("proposalId 非法");
  if (!isRecord(raw) || raw.proposalId !== proposalId) return fail("proposalId 不一致");
  if (typeof raw.status !== "string" || !STATUSES.has(raw.status as ProposalRecord["status"])) {
    return fail("status 非法");
  }
  if (typeof raw.kind !== "string" || !KINDS.has(raw.kind as ProposalRecord["kind"])) {
    return fail("kind 非法");
  }
  if (typeof raw.origin !== "string" || !ORIGINS.has(raw.origin as ProposalRecord["origin"])) {
    return fail("origin 非法");
  }
  if (typeof raw.targetPageId !== "string" || !PAGE_ID_RE.test(raw.targetPageId)) {
    return fail("targetPageId 非法");
  }
  if (
    raw.baseSha256 !== null &&
    (typeof raw.baseSha256 !== "string" || !SHA256_RE.test(raw.baseSha256))
  ) {
    return fail("baseSha256 非法");
  }
  if (!isStringArray(raw.sources)) return fail("sources 非法");
  if (!isBoundedString(raw.summary, 0, 8000)) return fail("summary 非法");
  if (!isBoundedString(raw.originRef, 1, 512)) return fail("originRef 非法");
  if (!isBoundedString(raw.createdAt, 1, 64)) return fail("createdAt 非法");
  // expiresAt 语法非法不按损坏处理：由重放/展示路径标记为已过期。
  if (!isBoundedString(raw.expiresAt, 0, 64)) return fail("expiresAt 非法");
  const recordKb = parseOptionalKbId(raw);
  if (recordKb !== undefined && typeof recordKb !== "string") return recordKb;
  const recordKbId = recordKb;
  if (!isRecord(raw.patch)) return fail("patch 非法");
  const p = raw.patch;
  if (typeof p.operation !== "string" || !OPERATIONS.has(p.operation as PagePatch["operation"])) {
    return fail("patch.operation 非法");
  }
  if (!isPageType(p.type)) return fail("patch.type 非法");
  if (!isBoundedString(p.title, 1, 500) || p.title.trim().length === 0) {
    return fail("patch.title 非法");
  }
  if (!isBoundedString(p.summary, 0, 8000)) return fail("patch.summary 非法");
  if (!isBoundedString(p.body, 0, MAX_PAGE_BYTES)) return fail("patch.body 非法");
  if (!isStringArray(p.aliases) || !isStringArray(p.tags) || !isStringArray(p.sources)) {
    return fail("patch 数组字段非法");
  }
  const patchKb = parseOptionalKbId(p);
  if (patchKb !== undefined && typeof patchKb !== "string") return patchKb;
  const patchKbId = patchKb;
  if (recordKbId && patchKbId && recordKbId !== patchKbId) {
    return fail("kbId 冲突（记录与 patch 不一致）");
  }
  const validFrom = parseOptionalString(p, "validFrom", 64);
  if (validFrom !== undefined && typeof validFrom !== "string") return validFrom;
  const validUntil = parseOptionalString(p, "validUntil", 64);
  if (validUntil !== undefined && typeof validUntil !== "string") return validUntil;
  const supersededBy = parseOptionalString(p, "supersededBy", 64);
  if (supersededBy !== undefined && typeof supersededBy !== "string") return supersededBy;
  if (p.archived !== undefined && typeof p.archived !== "boolean") {
    return fail("patch.archived 非法");
  }
  if (p.replaceSources !== undefined && typeof p.replaceSources !== "boolean") {
    return fail("patch.replaceSources 非法");
  }
  let appliesTo: AppliesTo | undefined;
  if (p.appliesTo !== undefined) {
    const validated = validateAppliesTo(p.appliesTo);
    if (!validated.ok) return fail("patch.appliesTo 非法");
    // 空对象/空字段是“清空适用范围”的显式标记，必须在投影中保留，不能退化成 undefined（沿用旧值）。
    appliesTo = validated.value ?? {};
  }
  const patch: PagePatch = {
    operation: p.operation as PagePatch["operation"],
    title: p.title,
    type: p.type,
    aliases: [...p.aliases],
    tags: [...p.tags],
    summary: p.summary,
    body: p.body,
    sources: [...p.sources],
    ...(typeof p.replaceSources === "boolean" ? { replaceSources: p.replaceSources } : {}),
    ...(patchKbId !== undefined ? { kbId: patchKbId } : {}),
    ...(appliesTo !== undefined ? { appliesTo } : {}),
    ...(validFrom !== undefined ? { validFrom } : {}),
    ...(validUntil !== undefined ? { validUntil } : {}),
    ...(supersededBy !== undefined ? { supersededBy } : {}),
    ...(typeof p.archived === "boolean" ? { archived: p.archived } : {}),
  };
  return {
    ok: true,
    record: {
      proposalId,
      kind: raw.kind as ProposalRecord["kind"],
      targetPageId: raw.targetPageId,
      baseSha256: raw.baseSha256 as string | null,
      patch,
      sources: [...raw.sources],
      summary: raw.summary,
      origin: raw.origin as ProposalRecord["origin"],
      originRef: raw.originRef,
      status: raw.status as ProposalRecord["status"],
      createdAt: raw.createdAt,
      expiresAt: raw.expiresAt,
      ...(recordKbId !== undefined ? { kbId: recordKbId } : {}),
    },
  };
}

/** 提案归属知识库口径（与提交路径 patch.kbId 优先保持一致）。 */
export function proposalKbId(record: ProposalRecord): string {
  return record.patch.kbId ?? record.kbId ?? "general";
}

/** 过期判定：非法 expiresAt 一律视为已过期，与 awiki_proposal 重放口径一致。 */
export function isProposalExpired(record: ProposalRecord, nowMs: number): boolean {
  const expires = Date.parse(record.expiresAt);
  return !Number.isFinite(expires) || expires <= nowMs;
}
