/**
 * 捕获队列与 worker（数学模型 §8）。
 * 职责：跳过策略、捕获截断（首尾 50/50、UTF-8 预算）、入队幂等、提案生成、租约处理。
 * 边界：只生成提案，不直接提交 Vault；审批由 host 审批适配器/工具执行。
 * 失败模式：队列满返回 skipped:queue_full；worker 异常 fail+重试（≤3 次→dead）。
 * 质量属性：FR-09/10、REL-02、UP-06、SEC-03。
 */
import type { AnicWikiConfig } from "../config";
import type { ActivityEvent } from "../contracts/events";
import type { ProposalRecord, QueueItem, WikiStore } from "../contracts/ports";
import {
  CAPTURE_ASSISTANT_MAX,
  CAPTURE_TOTAL_BYTES,
  CAPTURE_USER_MAX,
} from "../contracts/constants";
import { proposalExpiresAt } from "../shared/proposal-ttl";
import { sha256Hex, utf8ByteLength } from "../core/hash";
import { truncateHeadTail } from "../core/sanitize";
import { cleanSessionExperienceText } from "../core/knowledge-clean";
import { localDateKey } from "../core/temporal";
import {
  DEFAULT_KB_ID,
  dailyPageIdFor,
  legacyDailyPageId,
  normalizeKnowledgeBaseId,
  qualifiedDailyPageId,
  resolveDailyPageTarget,
  type KnowledgeBaseCaptureMode,
} from "../shared/knowledge-bases";
import type { QueueStore } from "../stores/queue-store";
import type { ProposalStore } from "../stores/proposal-store";

function trimByCodePoints(text: string, maxCodePoints: number): string {
  const arr = Array.from(text);
  return arr.length <= maxCodePoints ? text : arr.slice(0, maxCodePoints).join("");
}

function truncateBytesHeadTail(text: string, maxBytes: number): string {
  if (utf8ByteLength(text) <= maxBytes) return text;
  const chars = Array.from(text);
  const headBudget = Math.ceil((maxBytes - 3) / 2);
  const tailBudget = Math.floor((maxBytes - 3) / 2);
  let head = "";
  for (const ch of chars) {
    if (utf8ByteLength(head + ch) > headBudget) break;
    head += ch;
  }
  let tail = "";
  for (let i = chars.length - 1; i >= 0; i -= 1) {
    const next = `${chars[i]}${tail}`;
    if (utf8ByteLength(next) > tailBudget) break;
    tail = next;
  }
  return `${head}…${tail}`;
}

/** 用户/助手文本截断：user≤800、assistant≤2400 码点，合计≤4096 UTF-8 字节；入库前先做会话经验强清洗。 */
export function truncateCapture(
  user: string,
  assistant: string,
): { userText: string; assistantText: string; truncated: boolean } {
  const cleanedUser = cleanSessionExperienceText(user, {
    maxChars: CAPTURE_USER_MAX + 1,
    minMeaningfulChars: 0,
    keepFiller: true,
  }).text;
  const cleanedAssistant = cleanSessionExperienceText(assistant, {
    maxChars: CAPTURE_ASSISTANT_MAX + 1,
    minMeaningfulChars: 0,
    keepFiller: true,
  }).text;
  const u1 = truncateHeadTail(
    trimByCodePoints(cleanedUser, CAPTURE_USER_MAX + 1),
    CAPTURE_USER_MAX,
  );
  const a1 = truncateHeadTail(
    trimByCodePoints(cleanedAssistant, CAPTURE_ASSISTANT_MAX + 1),
    CAPTURE_ASSISTANT_MAX,
  );
  let truncated =
    Array.from(cleanedUser).length > CAPTURE_USER_MAX ||
    Array.from(cleanedAssistant).length > CAPTURE_ASSISTANT_MAX;
  let u = u1;
  let a = a1;
  if (utf8ByteLength(u) + utf8ByteLength(a) > CAPTURE_TOTAL_BYTES) {
    truncated = true;
    const uBytes = utf8ByteLength(u);
    const aBytes = utf8ByteLength(a);
    let uBudget: number;
    if (uBytes <= 16) {
      uBudget = uBytes;
    } else if (aBytes <= 16) {
      uBudget = CAPTURE_TOTAL_BYTES - aBytes;
    } else {
      const weighted = Math.floor((CAPTURE_TOTAL_BYTES * uBytes) / (uBytes + aBytes));
      uBudget = Math.max(16, Math.min(CAPTURE_TOTAL_BYTES - 16, weighted));
    }
    const aBudget = Math.max(0, CAPTURE_TOTAL_BYTES - uBudget);
    if (uBytes > uBudget) u = truncateBytesHeadTail(u, uBudget);
    if (aBytes > aBudget) a = truncateBytesHeadTail(a, aBudget);
  }
  return { userText: u, assistantText: a, truncated };
}

const META_KEYWORDS = /决定|方案|结论|设计|偏好|记住/;

export function skipReason(input: {
  mode: AnicWikiConfig["compilation"]["autoCapture"]["mode"];
  memorySaveCalled?: boolean;
  userText: string;
  vaultAvailable?: boolean;
  /** 目标知识库的捕获模式；off 表示该库不参与自动捕获队列。 */
  kbCaptureMode?: KnowledgeBaseCaptureMode;
}): string | null {
  if (input.mode === "off") return "skipped:disabled";
  if (input.kbCaptureMode === "off") return "skipped:kb_capture_off";
  if (input.memorySaveCalled) return "skipped:memory_save_called";
  const text = input.userText.trim();
  if (text.length <= 40 && !META_KEYWORDS.test(text)) return "skipped:meta_instruction";
  if (input.vaultAvailable === false) return "skipped:no_vault";
  return null;
}

export function originRefOf(sessionId: string, turn: number, seq: number): string {
  return sha256Hex(`${sessionId}:${turn}:${seq}`).slice(0, 16);
}

export function buildDailyProposal(
  item: QueueItem,
  now: Date,
  existingSha: string | null,
  targetPageId?: string,
  ttlDays?: number,
): ProposalRecord {
  const date = localDateKey(now);
  const userLine =
    cleanSessionExperienceText(item.userText ?? "", {
      maxChars: CAPTURE_USER_MAX,
      minMeaningfulChars: 0,
    }).text || "（空）";
  const assistantLine =
    cleanSessionExperienceText(item.assistantText ?? "", {
      maxChars: CAPTURE_ASSISTANT_MAX,
      minMeaningfulChars: 0,
    }).text || "（空）";
  const body = [`## Turn ${item.turn}`, "", `- 用户：${userLine}`, `- 助手：${assistantLine}`].join(
    "\n",
  );
  const summary = `Turn ${item.turn} 会话记录（${date}）`;
  const created = now.toISOString();
  const kbId = normalizeKnowledgeBaseId(item.kbId) ?? DEFAULT_KB_ID;
  return {
    proposalId: `p-${sha256Hex(`${item.key}:${created.slice(0, 10)}`).slice(0, 16)}`,
    kind: "chronicle",
    targetPageId: targetPageId ?? dailyPageIdFor(kbId, date),
    baseSha256: existingSha,
    kbId,
    patch: {
      operation: existingSha ? "append" : "create",
      title: `Daily ${date}`,
      type: "daily",
      aliases: [],
      tags: ["daily", "capture"],
      summary,
      body,
      sources: [],
      kbId,
    },
    sources: [],
    summary,
    origin: "capture",
    originRef: item.key,
    status: "pending",
    createdAt: created,
    expiresAt: proposalExpiresAt(now, ttlDays),
  };
}

export interface CaptureQueueDeps {
  queue: QueueStore;
  proposals: ProposalStore;
  wiki: WikiStore;
  now: () => Date;
  emit?: (event: ActivityEvent) => void;
  onProposal?: (proposal: ProposalRecord) => Promise<void>;
  /** 实时读取 governance.proposalRetentionDays；缺省回退 PROPOSAL_TTL_DAYS。 */
  proposalTtlDays?: () => number;
}

export class CaptureQueue {
  constructor(private readonly deps: CaptureQueueDeps) {}

  async enqueueTurn(input: {
    sessionId: string;
    sessionHash: string;
    turn: number;
    seq: number;
    userText: string;
    assistantText: string;
    memorySaveCalled?: boolean;
    vaultAvailable?: boolean;
    mode?: AnicWikiConfig["compilation"]["autoCapture"]["mode"];
    /** 目标知识库（缺省 general）。 */
    kbId?: string;
    /** 目标知识库捕获模式（缺省按 proposal 处理）。 */
    kbCaptureMode?: KnowledgeBaseCaptureMode;
  }): Promise<{ outcome: "queued" | "skipped" | "duplicate"; reason: string; key: string }> {
    const key = originRefOf(input.sessionId, input.turn, input.seq);
    const kbId = normalizeKnowledgeBaseId(input.kbId) ?? DEFAULT_KB_ID;
    const reason = skipReason({
      mode: input.mode ?? "proposal",
      ...(input.memorySaveCalled !== undefined ? { memorySaveCalled: input.memorySaveCalled } : {}),
      userText: input.userText,
      ...(input.vaultAvailable !== undefined ? { vaultAvailable: input.vaultAvailable } : {}),
      ...(input.kbCaptureMode !== undefined ? { kbCaptureMode: input.kbCaptureMode } : {}),
    });
    if (reason) {
      this.emit({ type: "capture", outcome: "skipped", reason, kbId });
      return { outcome: "skipped", reason, key };
    }
    const { userText, assistantText, truncated } = truncateCapture(
      input.userText,
      input.assistantText,
    );
    const now = this.deps.now();
    const item: QueueItem = {
      key,
      sessionHash: input.sessionHash,
      turn: input.turn,
      seq: input.seq,
      state: "pending",
      attempts: 0,
      reason: truncated ? "truncated" : "eligible",
      enqueuedAt: now.toISOString(),
      kbId,
      userText,
      assistantText,
    };
    const res = await this.deps.queue.add(item);
    if (!res.ok) {
      this.emit({
        type: "capture",
        outcome: "skipped",
        reason: `skipped:${res.reason ?? "queue_full"}`,
        kbId,
        degraded: true,
      });
      return { outcome: "skipped", reason: `skipped:${res.reason ?? "queue_full"}`, key };
    }
    this.emit({
      type: "capture",
      outcome: res.duplicate ? "duplicate" : "queued",
      reason: truncated ? "truncated" : "eligible",
      kbId,
    });
    return { outcome: res.duplicate ? "duplicate" : "queued", reason: item.reason, key };
  }

  async processNext(): Promise<boolean> {
    const now = this.deps.now();
    const item = await this.deps.queue.claim(now.getTime());
    if (!item) return false;
    try {
      const existingProposal = await this.deps.proposals.findByOriginRef(item.key);
      if (existingProposal) {
        // 上次提交失败后队列条目会重试：对仍 pending 的既有提案重新走一次审批/提交；
        // 已提交/已拒绝或审批不可用后队列已完成的情况不重复发布。
        if (existingProposal.status === "pending" && this.deps.onProposal) {
          await this.deps.onProposal(existingProposal);
        }
        await this.deps.queue.complete(item.key);
        this.emit({ type: "capture", outcome: "duplicate", reason: "proposal_exists" });
        return true;
      }
      const date = localDateKey(now);
      const kbId = normalizeKnowledgeBaseId(item.kbId) ?? DEFAULT_KB_ID;
      const legacyPage = await this.deps.wiki.getPage(legacyDailyPageId(date));
      const qualifiedId = qualifiedDailyPageId(kbId, date);
      const qualifiedPage =
        qualifiedId === legacyDailyPageId(date)
          ? legacyPage
          : await this.deps.wiki.getPage(qualifiedId);
      const target = resolveDailyPageTarget({
        kbId,
        date,
        qualifiedExists: Boolean(qualifiedPage),
        legacy: legacyPage ?? null,
      });
      const existing = target.pageId === qualifiedId ? qualifiedPage : legacyPage;
      const proposal = buildDailyProposal(
        item,
        now,
        existing?.sha256 ?? null,
        target.pageId,
        this.deps.proposalTtlDays?.(),
      );
      await this.deps.proposals.save(proposal);
      if (this.deps.onProposal) await this.deps.onProposal(proposal);
      await this.deps.queue.complete(item.key);
      this.emit({
        type: "capture",
        outcome: "proposal_created",
        proposalId: proposal.proposalId,
        kbId: proposal.kbId,
      });
      return true;
    } catch (err) {
      const reason = err instanceof Error ? err.message.slice(0, 120) : "unknown";
      const state = await this.deps.queue.fail(item.key, reason);
      this.emit({ type: "capture", outcome: state === "dead" ? "dead" : "retry", reason });
      return true;
    }
  }

  async drain(maxSteps = 20): Promise<number> {
    let processed = 0;
    while (processed < maxSteps && (await this.processNext())) processed += 1;
    return processed;
  }

  private emit(event: Record<string, unknown> & { type: "capture" }): void {
    this.deps.emit?.({ ts: this.deps.now().toISOString(), ...event });
  }
}
