/**
 * 运维只读提案详情投影（FR-58，v0.14.0 从 ops-service 拆分）。
 * 边界：仅白名单字段、裁剪正文与来源；不访问文件/网络。
 */
import type { ProposalRecord, WikiStore } from "../contracts/ports";
import type { ProposalDetailDto } from "../shared/ops-dto";
import { cleanKnowledgeText } from "../core/knowledge-clean";
import { sanitizeUntrusted, truncateSafe } from "../core/sanitize";
import { isProposalExpired } from "../shared/proposal-record";

const BODY_PREVIEW_CHARS = 12_000;

export interface ProposalProjectionContext {
  now: () => Date;
  degraded: () => string[];
  wiki: Pick<WikiStore, "getPage">;
  pageExists?: (pageId: string) => Promise<boolean>;
}

export function clipChars(text: string, max: number): { text: string; truncated: boolean } {
  const chars = Array.from(text);
  if (chars.length <= max) return { text, truncated: false };
  return { text: `${chars.slice(0, max).join("")}\n…`, truncated: true };
}

export async function projectProposal(
  ctx: ProposalProjectionContext,
  rec: ProposalRecord,
): Promise<ProposalDetailDto> {
  const nowMs = ctx.now().getTime();
  const expiresMs = Date.parse(rec.expiresAt);
  const pending = rec.status === "pending";
  const expired = rec.status === "expired" || (pending && isProposalExpired(rec, nowMs));
  const daysRemaining =
    pending && Number.isFinite(expiresMs)
      ? Math.max(0, Math.ceil((expiresMs - nowMs) / 86_400_000))
      : 0;
  const cleanedBody = cleanKnowledgeText(rec.patch.body).text;
  const body = clipChars(cleanedBody, BODY_PREVIEW_CHARS);
  let targetPageExists = false;
  try {
    targetPageExists = ctx.pageExists
      ? await ctx.pageExists(rec.targetPageId)
      : Boolean(await ctx.wiki.getPage(rec.targetPageId));
  } catch {
    targetPageExists = false;
  }
  const patch = rec.patch;
  const kbId = patch.kbId ?? rec.kbId;
  return {
    proposalId: rec.proposalId,
    kind: rec.kind,
    status: rec.status,
    origin: rec.origin,
    targetPageId: rec.targetPageId,
    ...(kbId ? { kbId } : {}),
    summary: truncateSafe(
      sanitizeUntrusted(cleanKnowledgeText(rec.summary).text).replace(/\s+/g, " "),
      300,
      "…",
    ),
    createdAt: rec.createdAt,
    expiresAt: rec.expiresAt,
    expired,
    daysRemaining,
    baseSha256: rec.baseSha256,
    sources: rec.sources.slice(0, 20).map((s) => s.slice(0, 160)),
    targetPageExists,
    patch: {
      operation: patch.operation,
      title: truncateSafe(sanitizeUntrusted(patch.title), 160, "…"),
      type: patch.type,
      summary: truncateSafe(sanitizeUntrusted(cleanKnowledgeText(patch.summary).text), 300, "…"),
      bodyPreview: body.text,
      bodyTruncated: body.truncated,
      tags: patch.tags.slice(0, 20).map((t) => t.slice(0, 80)),
      aliases: patch.aliases.slice(0, 20).map((a) => a.slice(0, 80)),
      sources: patch.sources.slice(0, 20).map((s) => s.slice(0, 160)),
      ...(kbId ? { kbId } : {}),
      ...(patch.validFrom ? { validFrom: patch.validFrom.slice(0, 64) } : {}),
      ...(patch.validUntil ? { validUntil: patch.validUntil.slice(0, 64) } : {}),
      ...(patch.supersededBy ? { supersededBy: patch.supersededBy.slice(0, 64) } : {}),
      ...(typeof patch.archived === "boolean" ? { archived: patch.archived } : {}),
    },
    degraded: ctx.degraded(),
  };
}
