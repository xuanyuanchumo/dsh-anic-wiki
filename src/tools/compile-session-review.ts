/**
 * awiki_compile 的独立会话复盘模式（Phase 2A）：生成候选 → 保存提案 → 逐条经宿主审批。
 * 职责：参数互斥校验、调用 SessionReviewRunner、按提案队列顺序提交并汇总状态。
 * 边界：不直接写 Vault；所有写入必须走 publishProposal/Host Approval；单次最多 3 个候选。
 * 失败模式：参数非法 AW_BAD_REQUEST；提案配额/存储错误向上抛出由 guarded 映射信封。
 * 质量属性：FR-33、FR-34、FR-35、SEC-04、REL-03。
 */
import { DomainError, okEnvelope, type ToolEnvelope } from "../contracts/errors";
import {
  REVIEW_SESSION_WINDOW_DEFAULT,
  REVIEW_SESSION_WINDOW_MAX,
  REVIEW_SESSION_WINDOW_MIN,
} from "../engines/session-review";
import type { SessionReviewItem } from "../host/session-review-service";
import type { ToolRuntime } from "./types";

interface PublishedItem extends Record<string, unknown> {
  candidateId: string;
  pageId: string;
  proposalId: string;
  suggestion: string;
  relatedPageIds: string[];
  suggestionDetail: string;
  status: "committed" | "pending" | "denied";
  sha256?: string;
}

function validateOnlySessionKeys(args: Record<string, unknown>): void {
  const extras = Object.keys(args).filter((k) => k !== "sessionReview" && k !== "sessionWindow");
  if (extras.length > 0) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      `sessionReview 为独立模式，不能与 ${extras.join(",")} 同时使用`,
      "仅传 sessionReview:true（可附 sessionWindow 2–20）",
    );
  }
}

function parseSessionWindow(args: Record<string, unknown>): number {
  const raw = args.sessionWindow;
  if (raw === undefined || raw === null) return REVIEW_SESSION_WINDOW_DEFAULT;
  if (
    typeof raw !== "number" ||
    !Number.isInteger(raw) ||
    raw < REVIEW_SESSION_WINDOW_MIN ||
    raw > REVIEW_SESSION_WINDOW_MAX
  ) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      `sessionWindow 必须为 ${REVIEW_SESSION_WINDOW_MIN}..${REVIEW_SESSION_WINDOW_MAX} 的整数`,
      "传入 2–20 的会话窗口，或省略使用默认 3",
    );
  }
  return raw;
}

export async function runSessionReviewCompile(
  rt: ToolRuntime,
  args: Record<string, unknown>,
  exec?: unknown,
): Promise<ToolEnvelope> {
  validateOnlySessionKeys(args);
  const sessionWindow = parseSessionWindow(args);
  const workspace =
    typeof rt.resolveWorkspaceDir === "function" ? await rt.resolveWorkspaceDir(exec) : undefined;
  // 仅当宿主提供会话 cwd 时限定复盘工作区；无会话上下文时保持全量兼容
  const result = await rt.sessionReview.generate({
    sessionWindow,
    ...(workspace?.source === "session" ? { workspaceDir: workspace.dir } : {}),
  });
  const published: PublishedItem[] = [];
  for (const item of result.items) {
    await rt.proposals.save(item.proposal);
    const pub = await rt.publishProposal(item.proposal, exec);
    published.push(toPublished(item, pub.status, pub.sha256));
  }
  const committed = published.filter((i) => i.status === "committed").length;
  const pending = published.filter((i) => i.status === "pending").length;
  const denied = published.filter((i) => i.status === "denied").length;
  const degraded = result.degradedReasons.length > 0;
  const data = {
    sessionReview: {
      available: result.available,
      degradedReasons: result.degradedReasons,
      sessionWindow: result.sessionWindow,
      workspaceScoped: result.workspaceScoped,
      sessionsExcludedByWorkspace: result.sessionsExcludedByWorkspace,
      sessionsScanned: result.sessionsScanned,
      sessionsUsed: result.sessionsUsed,
      turnsConsidered: result.turnsConsidered,
      generated: result.items.length,
      committed,
      pending,
      denied,
      skipped: result.skipped,
      rejected: result.rejected,
      rejectedTotal: result.rejectedTotal,
      items: published,
    },
  };
  if (!result.available) {
    return okEnvelope(
      "宿主未提供 sessionQuery，已跳过会话复盘候选生成；其余编译能力不受影响。",
      data,
      true,
    );
  }
  if (published.length === 0) {
    const detail =
      result.skipped.length > 0
        ? `已跳过 ${result.skipped.length} 条重复/已覆盖候选`
        : `未生成候选（使用 ${result.sessionsUsed}/${result.sessionsScanned} 个已结束会话，原因：${result.degradedReasons.join(",")}）`;
    return okEnvelope(`会话复盘未创建新提案：${detail}。`, data, degraded);
  }
  return okEnvelope(
    `会话复盘生成 ${published.length} 条提案并完成审批处理：committed ${committed} / pending ${pending} / denied ${denied}。`,
    data,
    degraded,
  );
}

function toPublished(
  item: SessionReviewItem,
  status: "committed" | "pending" | "denied" | "unavailable",
  sha256?: string,
): PublishedItem {
  const normalized: "committed" | "pending" | "denied" =
    status === "unavailable" ? "pending" : status;
  return {
    candidateId: item.candidate.candidateId,
    pageId: item.proposal.targetPageId,
    proposalId: item.proposal.proposalId,
    suggestion: item.suggestion,
    relatedPageIds: item.relatedPageIds,
    suggestionDetail: item.suggestionDetail,
    status: normalized,
    ...(sha256 ? { sha256 } : {}),
  };
}
