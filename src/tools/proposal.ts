/**
 * awiki_proposal：待审提案列表与重放审批入口（FR-66）。
 * 职责：省略 proposalId 列出最多 20 条待审提案；提供 proposalId 时校验记录后经宿主审批通道重放提交。
 * 边界：从不绕过宿主审批或乐观锁；不信任磁盘 JSON；不改写提案内容；不直写 Vault。
 * 失败模式：非法 ID AW_BAD_REQUEST；记录缺失 AW_NOT_FOUND；损坏 AW_STORE_CORRUPT；
 *   拒绝/过期/审批不可用 NOT_APPROVED；提交冲突 AW_WRITE_CONFLICT（保持 pending）。
 * 质量属性：FR-66、SEC-04、SEC-06、REL-03、COMPAT-04。
 */
import { MAX_PAGE_BYTES } from "../contracts/constants";
import { DomainError, failEnvelope, okEnvelope } from "../contracts/errors";
import type { PagePatch, ProposalRecord } from "../contracts/ports";
import { PROPOSAL_SCHEMA } from "../contracts/tools";
import { sanitizeInlineText } from "../core/sanitize";
import { validateAppliesTo, type AppliesTo } from "../shared/applicability";
import { PROPOSAL_ID_RE } from "../shared/ops-dto";
import { isPageType } from "../shared/page-types";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optStr } from "./validate";

const LIST_LIMIT = 20;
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
]);
const STATUSES = new Set<ProposalRecord["status"]>(["pending", "committed", "denied", "expired"]);
const OPERATIONS = new Set<PagePatch["operation"]>(["create", "update", "append"]);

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

function corrupt(): DomainError {
  return new DomainError(
    "AW_STORE_CORRUPT",
    "提案记录不完整或格式非法，已拒绝重放",
    "删除损坏提案文件或重新生成提案后再审批",
  );
}

function optionalKbId(obj: Record<string, unknown>): string | undefined {
  if (obj.kbId === undefined) return undefined;
  if (typeof obj.kbId !== "string" || !KB_ID_RE.test(obj.kbId)) throw corrupt();
  return obj.kbId;
}

function optionalStringField(
  obj: Record<string, unknown>,
  key: string,
  max: number,
): string | undefined {
  const value = obj[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value.length > max) throw corrupt();
  return value;
}

function kbIdOf(rec: ProposalRecord): string {
  return rec.kbId ?? rec.patch.kbId ?? "general";
}

/** 校验磁盘 ProposalRecord 的字段与类型，并投影为仅含白名单字段的干净记录。 */
function parseStoredRecord(raw: unknown, proposalId: string): ProposalRecord {
  if (!isRecord(raw) || raw.proposalId !== proposalId) throw corrupt();
  if (typeof raw.status !== "string" || !STATUSES.has(raw.status as ProposalRecord["status"])) {
    throw corrupt();
  }
  if (typeof raw.kind !== "string" || !KINDS.has(raw.kind as ProposalRecord["kind"])) {
    throw corrupt();
  }
  if (typeof raw.origin !== "string" || !ORIGINS.has(raw.origin as ProposalRecord["origin"])) {
    throw corrupt();
  }
  if (typeof raw.targetPageId !== "string" || !PAGE_ID_RE.test(raw.targetPageId)) throw corrupt();
  if (
    raw.baseSha256 !== null &&
    (typeof raw.baseSha256 !== "string" || !SHA256_RE.test(raw.baseSha256))
  ) {
    throw corrupt();
  }
  if (!isStringArray(raw.sources)) throw corrupt();
  if (!isBoundedString(raw.summary, 0, 8000)) throw corrupt();
  if (!isBoundedString(raw.originRef, 1, 512)) throw corrupt();
  if (!isBoundedString(raw.createdAt, 1, 64)) throw corrupt();
  // expiresAt 语法非法不按损坏处理：由重放路径标记为 expired 并返回 NOT_APPROVED。
  if (!isBoundedString(raw.expiresAt, 0, 64)) throw corrupt();
  const recordKbId = optionalKbId(raw);
  if (!isRecord(raw.patch)) throw corrupt();
  const p = raw.patch;
  if (typeof p.operation !== "string" || !OPERATIONS.has(p.operation as PagePatch["operation"])) {
    throw corrupt();
  }
  if (!isPageType(p.type)) throw corrupt();
  if (!isBoundedString(p.title, 1, 500) || p.title.trim().length === 0) throw corrupt();
  if (!isBoundedString(p.summary, 0, 8000)) throw corrupt();
  if (!isBoundedString(p.body, 0, MAX_PAGE_BYTES)) throw corrupt();
  if (!isStringArray(p.aliases) || !isStringArray(p.tags) || !isStringArray(p.sources)) {
    throw corrupt();
  }
  const patchKbId = optionalKbId(p);
  const validFrom = optionalStringField(p, "validFrom", 64);
  const validUntil = optionalStringField(p, "validUntil", 64);
  const supersededBy = optionalStringField(p, "supersededBy", 64);
  let appliesTo: AppliesTo | undefined;
  if (p.appliesTo !== undefined) {
    const validated = validateAppliesTo(p.appliesTo);
    if (!validated.ok) throw corrupt();
    appliesTo = validated.value;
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
    ...(patchKbId !== undefined ? { kbId: patchKbId } : {}),
    ...(appliesTo !== undefined ? { appliesTo } : {}),
    ...(validFrom !== undefined ? { validFrom } : {}),
    ...(validUntil !== undefined ? { validUntil } : {}),
    ...(supersededBy !== undefined ? { supersededBy } : {}),
  };
  return {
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
  };
}

function isExpired(record: ProposalRecord, nowMs: number): boolean {
  const expires = Date.parse(record.expiresAt);
  return !Number.isFinite(expires) || expires <= nowMs;
}

function resultData(
  record: ProposalRecord,
  status: ProposalRecord["status"],
  committed: boolean,
): Record<string, unknown> {
  return {
    proposalId: record.proposalId,
    pageId: record.targetPageId,
    kbId: kbIdOf(record),
    status,
    committed,
  };
}

function pendingItem(record: ProposalRecord, nowMs: number): Record<string, unknown> {
  const patch: Record<string, unknown> = isRecord(record.patch) ? record.patch : {};
  const title = typeof patch.title === "string" ? sanitizeInlineText(patch.title, 120) : "";
  const operation =
    typeof patch.operation === "string" && OPERATIONS.has(patch.operation as PagePatch["operation"])
      ? (patch.operation as PagePatch["operation"])
      : "";
  const kbId =
    typeof record.kbId === "string" && record.kbId
      ? record.kbId
      : typeof patch.kbId === "string" && patch.kbId
        ? patch.kbId
        : undefined;
  return {
    proposalId: record.proposalId,
    targetPageId: typeof record.targetPageId === "string" ? record.targetPageId.slice(0, 64) : "",
    ...(kbId ? { kbId: kbId.slice(0, 40) } : {}),
    title,
    operation,
    origin: typeof record.origin === "string" ? record.origin.slice(0, 32) : "",
    createdAt: typeof record.createdAt === "string" ? record.createdAt.slice(0, 64) : "",
    expiresAt: typeof record.expiresAt === "string" ? record.expiresAt.slice(0, 64) : "",
    expired: isExpired(record, nowMs),
  };
}

export function createProposalTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_proposal",
    "查看待审提案或重放指定提案：省略 proposalId 列出最多 20 条待审提案；提供 proposalId 时校验记录并经宿主审批通道提交，保留乐观锁与幂等，不绕过审批直接写入。",
    PROPOSAL_SCHEMA,
    (raw, exec) =>
      guarded(async () => {
        const args = asObject(raw ?? {});
        const proposalId = optStr(args, "proposalId", 80);
        const nowMs = rt.now().getTime();
        if (!proposalId) {
          const pending = (await rt.proposals.listAll()).filter(
            (p) =>
              isRecord(p) &&
              typeof p.proposalId === "string" &&
              PROPOSAL_ID_RE.test(p.proposalId) &&
              p.status === "pending",
          );
          const total = pending.length;
          const items = pending.slice(0, LIST_LIMIT).map((p) => pendingItem(p, nowMs));
          const truncated = total > LIST_LIMIT;
          const text =
            total === 0
              ? "当前没有待审提案。"
              : `待审提案共 ${total} 条${truncated ? `（仅显示最近 ${LIST_LIMIT} 条）` : ""}：${items
                  .map(
                    (item) =>
                      `${String(item.proposalId)} ${String(item.operation)} ${String(item.targetPageId)}「${String(item.title)}」`,
                  )
                  .join("；")}。`;
          return okEnvelope(text, { items, total, truncated });
        }
        if (!PROPOSAL_ID_RE.test(proposalId)) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            `proposalId 非法：${proposalId}`,
            "省略 proposalId 列出待审提案后选择有效 ID",
          );
        }
        const stored = await rt.proposals.get(proposalId);
        if (stored === undefined) {
          throw new DomainError(
            "AW_NOT_FOUND",
            `提案不存在或已清理：${proposalId}`,
            "省略 proposalId 列出当前待审提案",
          );
        }
        const rec = parseStoredRecord(stored, proposalId);
        if (rec.status === "committed") {
          return okEnvelope(`提案 ${rec.proposalId} 已提交到 ${rec.targetPageId}，无需重复审批。`, {
            ...resultData(rec, "committed", true),
            deduplicated: true,
          });
        }
        if (rec.status === "denied") {
          return failEnvelope(
            "NOT_APPROVED",
            `提案 ${rec.proposalId} 已被审批拒绝，不能重放。`,
            "修改内容后重新生成提案",
            resultData(rec, "denied", false),
          );
        }
        if (rec.status === "expired" || isExpired(rec, nowMs)) {
          if (rec.status === "pending") {
            try {
              await rt.proposals.updateStatus(rec.proposalId, "expired");
            } catch (err) {
              rt.logger?.warn?.(
                `anic-wiki: 标记过期提案失败 ${rec.proposalId}：${err instanceof Error ? err.message : String(err)}`,
              );
            }
          }
          return failEnvelope(
            "NOT_APPROVED",
            `提案 ${rec.proposalId} 已过期，不能重放。`,
            "重新生成提案后再审批",
            resultData(rec, "expired", false),
          );
        }
        const published = await rt.publishProposal(rec, exec);
        if (published.status === "committed") {
          return okEnvelope(`已通过审批并提交提案 ${rec.proposalId}，写入 ${published.pageId}。`, {
            proposalId: rec.proposalId,
            pageId: published.pageId,
            kbId: kbIdOf(rec),
            status: "committed",
            ...(published.sha256 ? { sha256: published.sha256 } : {}),
            committed: true,
          });
        }
        if (published.status === "denied") {
          return failEnvelope(
            "NOT_APPROVED",
            `提案 ${rec.proposalId} 被审批拒绝，未写入 ${rec.targetPageId}。`,
            "确认提案内容或修改后重新生成提案",
            resultData(rec, "denied", false),
          );
        }
        return failEnvelope(
          "NOT_APPROVED",
          `提案 ${rec.proposalId} 尚未获批，保持待审状态。`,
          "在宿主审批界面通过该提案，或在具备审批上下文的会话中重试 awiki_proposal",
          resultData(rec, "pending", false),
        );
      }),
  );
}
