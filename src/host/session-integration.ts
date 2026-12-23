/**
 * 会话侧集成：逐轮自动召回（agent/pre-step）、慢快照（systemPrompt.context）、完成捕获（session/event）。
 * 职责：pre-step 先 await next() 后注入符合 DSH 消息契约的 recall 用户消息；真实 (session,event) 事件由 TurnCaptureTracker 折叠；
 *   40ms 级硬截止；每 (session,turn) 一次；捕获 O(1) 入队后微任务处理。
 * 边界：文本提取/截止/快照纯函数在 session-text；事件折叠在 session-capture；失败一律返回原决策。
 * 失败模式：召回超时/异常记录日志并透传；捕获只入队，不阻塞 turn/end。
 * 质量属性：FR-01/02/03、PERF-03、REL-02、SEC-05。
 */
import { randomUUID } from "node:crypto";
import type { AnicWikiConfig } from "../config";
import type { ActivityEvent } from "../contracts/events";
import { PLUGIN_RECORD_TYPES, makeRecallSource } from "../contracts/events";
import type { CaptureQueue } from "../engines/capture-queue";
import type { RecallEngine } from "../engines/recall";
import { estimateTokens, sha256Hex } from "../core/hash";
import { buildKnowledgeBaseDescriptors, resolveCaptureTarget } from "../shared/knowledge-bases";
import type { HostLogger } from "./ctx-get";
import type { HostProbeResult } from "./host-probe";
import type { QueueWorker } from "./queue-worker";
import type { QueueStore } from "../stores/queue-store";
import {
  buildSnapshotText,
  extractLastUserText,
  findLastUserMessage,
  isRecallInjectMessage,
  strVal,
  withDeadline,
} from "./session-text";
import { TurnCaptureTracker, isRecord, sessionIdOf, type CapturedTurn } from "./session-capture";

export interface SessionIntegrationDeps {
  version: string;
  config: AnicWikiConfig;
  logger: HostLogger;
  now: () => Date;
  emit: (event: ActivityEvent) => void;
  recall: RecallEngine;
  queue: CaptureQueue;
  queueStore?: QueueStore;
  worker?: QueueWorker;
  probe: HostProbeResult;
  degraded: () => string[];
  vaultAvailable: () => boolean;
  proposalCount: () => Promise<number>;
  saveSessionRecord?: (
    session: unknown,
    type: string,
    data: Record<string, unknown>,
  ) => Promise<boolean>;
}

export interface PreStepPayload {
  messages?: unknown[];
  turn?: number;
  step?: number;
  sessionId?: string;
  session?: { id?: string };
  agent?: { session?: { id?: string } };
  signal?: AbortSignal;
  [k: string]: unknown;
}

export interface PreStepDecision {
  kind: "reject" | "enter";
  messages?: unknown[];
  startsRequestSeries?: boolean;
  [k: string]: unknown;
}

export type { PreStepDecision as SessionPreStepDecision };
export { extractLastUserText, isRecallInjectMessage, withDeadline, buildSnapshotText };

export class SessionIntegration {
  private readonly seenTurns = new Set<string>();
  private readonly capture = new TurnCaptureTracker();
  private enqueueChain: Promise<void> = Promise.resolve();
  private recoverChain: Promise<void> = Promise.resolve();
  private pendingRecords = new Set<Promise<unknown>>();
  private pendingSteps = new Set<Promise<unknown>>();
  private disposed = false;
  /** 接线打点（ANIC-69）：宿主对未声明事件名也注册成功，只能靠首次派发证明真的接线。 */
  private firstPreStepAt: string | null = null;
  private firstSessionEventAt: string | null = null;
  /** 首轮 pre-step 已到达但最终未注入任何内容的次数（用于区分"接线了但无命中"与"没接线"）。 */
  private preStepSeen = 0;

  constructor(private readonly deps: SessionIntegrationDeps) {}

  /** 接线状态：recallWired 由首次 agent/pre-step 派发证明；captureWired 由首次 session/event 证明。 */
  wiringStatus(): {
    recallWired: boolean;
    captureWired: boolean;
    preStepSeen: number;
    firstPreStepAt: string | null;
    firstSessionEventAt: string | null;
  } {
    return {
      recallWired: this.firstPreStepAt !== null,
      captureWired: this.firstSessionEventAt !== null,
      preStepSeen: this.preStepSeen,
      firstPreStepAt: this.firstPreStepAt,
      firstSessionEventAt: this.firstSessionEventAt,
    };
  }

  private trackRecord(promise: Promise<unknown>): void {
    this.pendingRecords.add(promise);
    void promise.finally(() => this.pendingRecords.delete(promise)).catch(() => undefined);
  }

  /** 等待已接收事件入队、租约恢复、会话记录写入与在途 pre-step 完成（用于卸载/测试收尾）。 */
  async flush(): Promise<void> {
    await Promise.resolve();
    await this.enqueueChain.catch(() => undefined);
    await this.recoverChain.catch(() => undefined);
    await Promise.allSettled(Array.from(this.pendingRecords));
    await Promise.allSettled(Array.from(this.pendingSteps));
  }

  /** 卸载：停止接收新事件，并等待已排队微任务/写入完成。 */
  async dispose(): Promise<void> {
    if (this.disposed) {
      await this.flush();
      return;
    }
    this.disposed = true;
    await this.flush();
  }

  snapshotText(): string {
    if (this.disposed) return "";
    try {
      return buildSnapshotText({
        version: this.deps.version,
        config: this.deps.config,
        probe: this.deps.probe,
        degraded: this.deps.degraded(),
        lastTraces: this.deps.recall.listTraces(2),
      });
    } catch {
      return "";
    }
  }

  async statusSnapshot(): Promise<{ tokens: number }> {
    const text = this.snapshotText();
    return { tokens: estimateTokens(text) };
  }

  private markSeen(key: string): boolean {
    if (this.seenTurns.has(key)) return false;
    this.seenTurns.add(key);
    if (this.seenTurns.size > 256) {
      const first = this.seenTurns.values().next().value;
      if (typeof first === "string") this.seenTurns.delete(first);
    }
    return true;
  }

  /** pre-step 瀑布回调入口：登记在途步骤，供卸载时等待其收敛（仍透传宿主 next()）。 */
  handlePreStep(
    payload: PreStepPayload,
    next: () => Promise<PreStepDecision>,
  ): Promise<PreStepDecision> {
    const step = this.runPreStep(payload, next);
    this.pendingSteps.add(step);
    void step.finally(() => this.pendingSteps.delete(step)).catch(() => undefined);
    return step;
  }

  /** pre-step 实现：先 next()；卸载/热重载开始后立即透传原决策，不再召回、注入或写会话记录。 */
  private async runPreStep(
    payload: PreStepPayload,
    next: () => Promise<PreStepDecision>,
  ): Promise<PreStepDecision> {
    // 打点必须在 next() 之前：只要宿主派发了 pre-step，就证明接线成功，
    // 与后续是否命中/是否注入无关（否则"无命中"会被误判为"未接线"）。
    if (this.firstPreStepAt === null) {
      this.firstPreStepAt = this.deps.now().toISOString();
      this.deps.logger.info?.(`anic-wiki: 首次收到 agent/pre-step，逐轮召回已接线`);
    }
    this.preStepSeen += 1;
    const decision = await next();
    if (this.disposed) return decision;
    try {
      const cfg = this.deps.config;
      if (!cfg.recall.enabled) return decision;
      if (!decision || decision.kind !== "enter" || !Array.isArray(decision.messages))
        return decision;
      if (payload?.signal?.aborted) return decision;
      const messages = payload.messages;
      if (!Array.isArray(messages) || messages.length === 0) return decision;
      const last = findLastUserMessage(messages);
      if (!last) return decision;
      const query = last.text;
      // 真实 DSH pre-step 载荷不含 session；用 agent/inbox/spliced 建立的 messageId→session 映射反查。
      const explicitSession = payload.session ?? payload.agent?.session;
      const resolved = this.capture.resolveSession(messages);
      const sessionObj = explicitSession ?? resolved?.session;
      const sessionId =
        strVal(payload.sessionId) ||
        sessionIdOf(explicitSession) ||
        resolved?.sessionId ||
        (last.id ? `msg:${last.id}` : "unknown");
      const turn = typeof payload.turn === "number" ? payload.turn : 0;
      const key = `${sessionId}:${turn}`;
      if (!this.markSeen(key)) return decision;
      const sessionHash = sha256Hex(sessionId).slice(0, 16);
      const result = await withDeadline(
        this.deps.recall.recall({ query, sessionHash, turn }),
        cfg.recall.deadlineMs,
      );
      if (this.disposed) return decision;
      const { trace, plan } = result;
      this.deps.emit({
        ts: this.deps.now().toISOString(),
        type: "recall",
        traceId: trace.traceId,
        route: trace.route,
        reason: trace.reason,
        tokens: trace.tokens.total,
        latencyMs: trace.latencyMs,
        dropped: trace.droppedIds.length,
        sessionHash,
        turn,
      });
      if (this.deps.config.audit.sessionRecords && this.deps.saveSessionRecord) {
        const record = this.deps
          .saveSessionRecord(sessionObj, PLUGIN_RECORD_TYPES.recallDecision, {
            traceId: trace.traceId,
            route: trace.route,
            tokens: trace.tokens.total,
            dropped: trace.droppedIds.length,
            latencyMs: trace.latencyMs,
          })
          .catch(() => false);
        this.trackRecord(record);
      }
      if (!plan.inject || !result.messageText) return decision;
      if (decision.messages.some((m) => isRecallInjectMessage(m))) return decision;
      const inject = {
        id: randomUUID(),
        role: "user",
        source: makeRecallSource(trace.traceId, plan.tokens.total),
        content: [{ type: "text", text: result.messageText }],
      };
      return { ...decision, messages: [...decision.messages, inject] };
    } catch (err) {
      this.deps.logger.warn?.(
        `anic-wiki: 召回失败/超时，已透传原决策：${err instanceof Error ? err.message : String(err)}`,
      );
      return decision;
    }
  }

  /** session/event 回调：兼容真实 (session, event) 与旧测试合成载荷；只折叠状态，turn/end 入队。 */
  handleSessionEvent(payload: unknown, second?: unknown): void {
    if (this.disposed) return;
    // 接线打点：首次收到 session/event 才能证明宿主真的派发（ctx.on 对任意名都注册成功）。
    if (this.firstSessionEventAt === null) {
      this.firstSessionEventAt = this.deps.now().toISOString();
      this.deps.logger.info?.(`anic-wiki: 首次收到 session/event，会话捕获已接线`);
    }
    try {
      const parsed = this.extractEvent(payload, second);
      if (!parsed) return;
      const action = this.capture.observe(parsed.session, parsed.event);
      if (!action) return;
      if (action.kind === "recover") {
        this.scheduleRecover();
        return;
      }
      const turn = action.payload;
      queueMicrotask(() => {
        this.enqueueChain = this.enqueueChain
          .then(() => this.enqueueAndNotify(turn))
          .catch((err) => {
            this.deps.logger.warn?.(
              `anic-wiki: 捕获入队链异常：${err instanceof Error ? err.message : String(err)}`,
            );
          });
      });
    } catch (err) {
      this.deps.logger.warn?.(
        `anic-wiki: session/event 处理失败（已忽略）：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private scheduleRecover(): void {
    if (this.disposed) return;
    queueMicrotask(() => {
      this.recoverChain = this.recoverChain
        .then(async () => {
          try {
            await (
              this.deps.worker
                ? this.deps.worker.recover(this.deps.now().getTime())
                : this.deps.queueStore?.recoverExpired(this.deps.now().getTime())
            )?.catch(() => undefined);
          } catch {
            /* 忽略恢复异常，保持 O(1) 回调 */
          }
        })
        .catch(() => undefined);
    });
  }

  /** 归一化事件回调参数：真实宿主是 (session, event)，兼容旧合成载荷 (eventWithSession)。 */
  private extractEvent(
    payload: unknown,
    second: unknown,
  ): { session: unknown; event: Record<string, unknown> } | null {
    const first = isRecord(payload) ? payload : undefined;
    const other = isRecord(second) ? second : undefined;
    let event: Record<string, unknown> | undefined;
    let session: unknown;
    if (first && typeof first.type === "string") {
      event = first;
      session = other ?? first.session;
    } else if (other && typeof other.type === "string") {
      event = other;
      session = first ?? other.session;
    } else if (other && isRecord(other.event) && typeof other.event.type === "string") {
      event = other.event;
      session = first ?? other.session;
    } else if (first && isRecord(first.event) && typeof first.event.type === "string") {
      event = first.event;
      session = other ?? first.session;
    }
    if (!event) return null;
    return { session: session ?? event.session, event };
  }

  /** 串行执行：入队（原子写）后通知独立队列 worker；不在 session/event 回调内 drain。 */
  private async enqueueAndNotify(input: CapturedTurn): Promise<void> {
    try {
      const kbConfig = this.deps.config.knowledgeBases;
      const target = resolveCaptureTarget(
        buildKnowledgeBaseDescriptors(kbConfig.custom),
        kbConfig.defaultWrite,
      );
      const enqueued = await this.deps.queue.enqueueTurn({
        sessionId: input.sessionId,
        sessionHash: sha256Hex(input.sessionId).slice(0, 16),
        turn: input.turn,
        seq: input.seq,
        userText: input.userText,
        assistantText: input.assistantText,
        memorySaveCalled: input.memorySaveCalled,
        vaultAvailable: this.deps.vaultAvailable(),
        mode: this.deps.config.compilation.autoCapture.mode,
        kbId: target.kbId,
        kbCaptureMode: target.captureMode,
      });
      if (this.deps.config.audit.sessionRecords && this.deps.saveSessionRecord) {
        const record = this.deps
          .saveSessionRecord(input.session, PLUGIN_RECORD_TYPES.captureDecision, {
            outcome: enqueued.outcome,
            reason: enqueued.reason,
            key: enqueued.key,
            kbId: target.kbId,
          })
          .catch(() => false);
        this.trackRecord(record);
      }
      if (enqueued.outcome === "queued") {
        if (this.deps.worker) this.deps.worker.notify(input.sessionId);
        else await this.deps.queue.drain(5);
      }
    } catch (err) {
      this.deps.logger.warn?.(
        `anic-wiki: 捕获入队失败：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
}
