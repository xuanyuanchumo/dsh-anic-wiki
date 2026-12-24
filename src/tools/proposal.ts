/**
 * awiki_proposal：待审提案列表与重放审批入口（FR-66）。
 * 职责：省略 proposalId 列出最多 20 条待审提案；提供 proposalId 时校验记录后经宿主审批通道重放提交。
 * 边界：从不绕过宿主审批或乐观锁；不信任磁盘 JSON；不改写提案内容；不直写 Vault。
 * 失败模式：非法 ID AW_BAD_REQUEST；记录缺失 AW_NOT_FOUND；损坏 AW_STORE_CORRUPT；
 *   拒绝/过期/审批不可用 NOT_APPROVED；提交冲突 AW_WRITE_CONFLICT（保持 pending）。
 * 质量属性：FR-66、SEC-04、SEC-06、REL-03、COMPAT-04。
 */
import { DomainError, failEnvelope, okEnvelope } from "../contracts/errors";
import type { PagePatch, ProposalRecord } from "../contracts/ports";
import { PROPOSAL_SCHEMA } from "../contracts/tools";
import { sanitizeInlineText } from "../core/sanitize";
import { PROPOSAL_ID_RE } from "../shared/ops-dto";
import { isProposalExpired, parseProposalRecord, proposalKbId } from "../shared/proposal-record";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optStr } from "./validate";

const LIST_LIMIT = 20;
const OPERATIONS = new Set<PagePatch["operation"]>(["create", "update", "append"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function corrupt(detail: string): DomainError {
  return new DomainError(
    "AW_STORE_CORRUPT",
    `提案记录不完整或格式非法（${detail}），已拒绝重放`,
    "删除损坏提案文件或重新生成提案后再审批",
  );
}

function resultData(
  record: ProposalRecord,
  status: ProposalRecord["status"],
  committed: boolean,
): Record<string, unknown> {
  return {
    proposalId: record.proposalId,
    pageId: record.targetPageId,
    kbId: proposalKbId(record),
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
    typeof record.patch.kbId === "string" && record.patch.kbId
      ? record.patch.kbId
      : typeof record.kbId === "string" && record.kbId
        ? record.kbId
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
    expired: isProposalExpired(record, nowMs),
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
          const pending: ProposalRecord[] = [];
          for (const stored of await rt.proposals.listAll()) {
            if (
              !isRecord(stored) ||
              typeof stored.proposalId !== "string" ||
              !PROPOSAL_ID_RE.test(stored.proposalId)
            ) {
              continue;
            }
            const parsed = parseProposalRecord(stored, stored.proposalId);
            if (!parsed.ok) {
              rt.logger?.warn?.(`anic-wiki: 跳过损坏提案 ${stored.proposalId}：${parsed.detail}`);
              continue;
            }
            if (parsed.record.status === "pending") pending.push(parsed.record);
          }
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
        const parsed = parseProposalRecord(stored, proposalId);
        if (!parsed.ok) throw corrupt(parsed.detail);
        const rec = parsed.record;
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
        if (rec.status === "expired" || isProposalExpired(rec, nowMs)) {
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
            kbId: proposalKbId(rec),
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
