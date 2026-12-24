/**
 * Phase 2A 会话复盘宿主适配器：读取可选 `ctx.sessionQuery` 的已结束会话语义文本，
 * 经确定性引擎聚类并由纯函数构建待审提案（不直接写 Vault、不调用审批）。
 * 职责：可选能力探测降级、会话过滤（非 live / 非 subagent）、事件裁剪与脱敏、提案建议与去重。
 * 边界：只读 sessionQuery 与本地 wiki/proposals；原始会话 ID 仅在本函数内瞬时使用，输出只保留 16 位哈希；
 *       单会话失败不阻断其它会话；最多读取窗口内 20 个会话 × 每会话最近 14 条消息。
 * 失败模式：服务缺失/调用失败/会话不足 → 返回空候选 + degradedReasons，不抛异常。
 * 质量属性：FR-33、FR-35、SEC-03、SEC-05、REL-04、COMPAT-02。
 */
import type { AnicWikiConfig } from "../config";
import type { PageRecord, ProposalRecord } from "../contracts/ports";
import type { ProposalStore } from "../stores/proposal-store";
import type { WikiStore } from "../contracts/ports";
import type { HostLogger } from "./ctx-get";
import { getService } from "./ctx-get";
import path from "node:path";
import { sha256Hex } from "../core/hash";
import { truncateSafe } from "../core/sanitize";
import { proposalExpiresAt } from "../shared/proposal-ttl";
import {
  buildReviewCandidates,
  REVIEW_MAX_CANDIDATES,
  REVIEW_SESSION_WINDOW_DEFAULT,
  REVIEW_SESSION_WINDOW_MAX,
  REVIEW_SESSION_WINDOW_MIN,
  type ReviewCandidate,
  type ReviewEventDigest,
  type ReviewRejected,
  type ReviewSessionDigest,
} from "../engines/session-review";
import {
  buildSessionReviewProposals,
  type ReviewSuggestionAction,
} from "../engines/session-review-proposal";

const MAX_EVENTS_PER_SESSION = 14;
const MAX_EVENT_TEXT_CHARS = 1600;
const MAX_REJECTED_OUTPUT = 20;

export interface SessionReviewItem {
  candidate: ReviewCandidate;
  proposal: ProposalRecord;
  suggestion: ReviewSuggestionAction;
  relatedPageIds: string[];
  suggestionDetail: string;
}

export interface SessionReviewSkipped {
  candidateId: string;
  pageId: string;
  suggestion: ReviewSuggestionAction;
  reason: string;
  detail: string;
}

export interface SessionReviewResult {
  available: boolean;
  degradedReasons: string[];
  sessionWindow: number;
  /** 是否按当前会话工作区限定复盘范围（宿主缺少 cwd 时 false，保持全量兼容）。 */
  workspaceScoped: boolean;
  /** 因 header.cwd 与当前会话工作区不一致而排除的已结束会话数。 */
  sessionsExcludedByWorkspace: number;
  sessionsScanned: number;
  sessionsUsed: number;
  turnsConsidered: number;
  items: SessionReviewItem[];
  skipped: SessionReviewSkipped[];
  rejected: ReviewRejected[];
  rejectedTotal: number;
}

export interface SessionReviewRunner {
  generate(opts?: {
    sessionWindow?: number;
    maxCandidates?: number;
    /** 当前会话工作区根；仅排除声明了不同 header.cwd 的会话，缺 cwd 的历史会话保留兼容。 */
    workspaceDir?: string;
  }): Promise<SessionReviewResult>;
}

export interface SessionReviewServiceDeps {
  ctx: unknown;
  config: AnicWikiConfig;
  now: () => Date;
  wiki: WikiStore;
  proposals: ProposalStore;
  logger?: HostLogger;
}

interface HostSessionQuery {
  listSessions?: () => Promise<unknown>;
  filterEvents?: (sessionId: string, filters: unknown[]) => Promise<unknown>;
}

interface HostSessionRecord {
  header?: {
    id?: unknown;
    createdAt?: unknown;
    origin?: unknown;
    cwd?: unknown;
    delegationDepth?: unknown;
  };
  live?: unknown;
  persisted?: unknown;
}

function workspaceKey(dir: string): string {
  const normalized = path.resolve(dir.trim());
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function clampWindow(raw: number | undefined): number {
  if (raw === undefined || !Number.isFinite(raw)) return REVIEW_SESSION_WINDOW_DEFAULT;
  return Math.max(REVIEW_SESSION_WINDOW_MIN, Math.min(REVIEW_SESSION_WINDOW_MAX, Math.floor(raw)));
}

function classifySession(
  record: unknown,
  scopeKey?: string,
): { id: string; createdAt: number } | "workspace_mismatch" | undefined {
  if (!record || typeof record !== "object") return undefined;
  const rec = record as HostSessionRecord;
  if (rec.live === true || rec.persisted === false) return undefined;
  const id = rec.header?.id;
  const createdAt = rec.header?.createdAt;
  const origin = typeof rec.header?.origin === "string" ? rec.header.origin : "";
  const depth = rec.header?.delegationDepth;
  if (
    typeof id !== "string" ||
    !id ||
    typeof createdAt !== "number" ||
    !Number.isFinite(createdAt)
  ) {
    return undefined;
  }
  const originLower = origin.toLowerCase();
  // 排除 subagent 与 side 辅助会话；rewind 分支会话属于独立用户会话，保持可用
  if (originLower === "subagent" || originLower === "side") return undefined;
  // 历史子会话可能缺少 origin，但 delegationDepth>0 明确表示子代理委派
  if (typeof depth === "number" && Number.isFinite(depth) && depth > 0) return undefined;
  const cwd = rec.header?.cwd;
  if (scopeKey && typeof cwd === "string" && cwd.trim() !== "") {
    if (workspaceKey(cwd) !== scopeKey) return "workspace_mismatch";
  }
  return { id, createdAt };
}

function toEvents(docs: unknown): ReviewEventDigest[] {
  if (!Array.isArray(docs)) return [];
  const rows = docs
    .filter((doc): doc is Record<string, unknown> => Boolean(doc && typeof doc === "object"))
    .slice()
    .sort((a, b) => Number(a.seq ?? 0) - Number(b.seq ?? 0));
  const events: ReviewEventDigest[] = [];
  for (const doc of rows) {
    const type = doc.type;
    const role =
      type === "user/message" ? "user" : type === "assistant/message" ? "assistant" : null;
    if (!role) continue;
    const raw = typeof doc.text === "string" ? doc.text.trim() : "";
    if (!raw) continue;
    events.push({ role, text: truncateSafe(raw, MAX_EVENT_TEXT_CHARS, "…") });
  }
  return events.slice(-MAX_EVENTS_PER_SESSION);
}

/** 构造会话复盘服务；任何宿主能力缺失都转为显式 degraded 结果，不影响插件其余功能。 */
export function createSessionReviewService(deps: SessionReviewServiceDeps): SessionReviewRunner {
  const { config, now, wiki, proposals, logger } = deps;
  return {
    async generate(opts = {}): Promise<SessionReviewResult> {
      const sessionWindow = clampWindow(opts.sessionWindow);
      const degradedReasons: string[] = ["deterministic_only"];
      if (config.compilation.llm.enabled) degradedReasons.push("llm_unavailable");
      const scopeKey =
        typeof opts.workspaceDir === "string" && opts.workspaceDir.trim() !== ""
          ? workspaceKey(opts.workspaceDir)
          : undefined;
      const base: SessionReviewResult = {
        available: false,
        degradedReasons,
        sessionWindow,
        workspaceScoped: scopeKey !== undefined,
        sessionsExcludedByWorkspace: 0,
        sessionsScanned: 0,
        sessionsUsed: 0,
        turnsConsidered: 0,
        items: [],
        skipped: [],
        rejected: [],
        rejectedTotal: 0,
      };
      const service = getService(deps.ctx, "sessionQuery") as HostSessionQuery | undefined;
      if (
        typeof service?.listSessions !== "function" ||
        typeof service?.filterEvents !== "function"
      ) {
        degradedReasons.push("host_session_query_missing");
        return base;
      }
      base.available = true;
      let rawSessions: unknown;
      try {
        rawSessions = await service.listSessions();
      } catch (err) {
        degradedReasons.push("session_list_failed");
        logger?.warn?.(
          `anic-wiki: sessionQuery.listSessions 失败：${err instanceof Error ? err.message : String(err)}`,
        );
        return base;
      }
      if (!Array.isArray(rawSessions)) {
        degradedReasons.push("session_list_invalid");
        return base;
      }
      const eligible: Array<{ id: string; createdAt: number }> = [];
      for (const record of rawSessions) {
        const classified = classifySession(record, scopeKey);
        if (classified === "workspace_mismatch") base.sessionsExcludedByWorkspace += 1;
        else if (classified) eligible.push(classified);
      }
      eligible.sort(
        (a, b) => b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
      );
      base.sessionsScanned = eligible.length;
      const selected = eligible.slice(0, sessionWindow);
      const digests: ReviewSessionDigest[] = [];
      let readFailed = false;
      for (const session of selected) {
        let docs: unknown;
        try {
          docs = await service.filterEvents(session.id, [
            { kind: "type", values: ["user/message", "assistant/message"] },
            { kind: "surface", values: ["current"] },
          ]);
        } catch {
          readFailed = true;
          continue;
        }
        const events = toEvents(docs);
        if (events.length === 0) continue;
        digests.push({
          sessionIdHash: sha256Hex(`session:${session.id}`).slice(0, 16),
          createdAt: session.createdAt,
          events,
        });
      }
      if (readFailed) degradedReasons.push("session_read_failed");
      base.sessionsUsed = digests.length;
      if (digests.length < REVIEW_SESSION_WINDOW_MIN) {
        degradedReasons.push("insufficient_sessions");
        return base;
      }
      const built = buildReviewCandidates(digests, {
        maxCandidates: opts.maxCandidates ?? REVIEW_MAX_CANDIDATES,
      });
      base.turnsConsidered = built.turnsConsidered;
      base.rejected = built.rejected.slice(0, MAX_REJECTED_OUTPUT);
      base.rejectedTotal = built.rejected.length;
      if (built.candidates.length === 0) {
        degradedReasons.push("no_candidates");
        return base;
      }
      let existingPages: PageRecord[] = [];
      let existingProposals: ProposalRecord[] = [];
      try {
        existingPages = await wiki.listPages();
      } catch {
        degradedReasons.push("pages_unavailable");
      }
      try {
        existingProposals = await proposals.listAll();
      } catch {
        degradedReasons.push("proposals_unavailable");
      }
      const nowDate = now();
      const nowIso = nowDate.toISOString();
      const expiresAt = proposalExpiresAt(nowDate, config.governance.proposalRetentionDays);
      const drafts = buildSessionReviewProposals({
        candidates: built.candidates,
        existingPages,
        existingProposals,
        nowIso,
        expiresAt,
      });
      for (const draft of drafts) {
        if (draft.dedupe) {
          base.skipped.push({
            candidateId: draft.candidate.candidateId,
            pageId: draft.proposal.targetPageId,
            suggestion: draft.suggestion,
            reason: draft.dedupeReason ?? "duplicate",
            detail: draft.suggestionDetail,
          });
        } else {
          base.items.push({
            candidate: draft.candidate,
            proposal: draft.proposal,
            suggestion: draft.suggestion,
            relatedPageIds: draft.relatedPageIds,
            suggestionDetail: draft.suggestionDetail,
          });
        }
      }
      return base;
    },
  };
}
