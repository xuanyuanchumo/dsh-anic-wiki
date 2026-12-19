/**
 * 会话事件捕获状态机：把真实 DSH `(session, event)` 事件流折叠为每轮可捕获文本与归属。
 * 职责：跟踪 turn/start → user/message → assistant/message → tool/call → turn/end；
 * 通过 agent/inbox/spliced 建立 messageId→session 映射，供无 session 标识的 pre-step 解析归属。
 * 边界：只做有界内存状态与纯提取；不读写存储、不调用宿主；不把正文写入日志。
 * 失败模式：缺字段/未知事件返回 null；状态容量有界（消息映射 512、活跃会话 64）。
 * 质量属性：FR-01/03/06、COMPAT-02、REL-02、SEC-05、MNT-01。
 */
import { extractText, sourceKindOf, strVal } from "./session-text";

export interface CapturedTurn {
  session: unknown;
  sessionId: string;
  turn: number;
  seq: number;
  userText: string;
  assistantText: string;
  memorySaveCalled: boolean;
}

export type SessionCaptureAction =
  | { kind: "capture"; payload: CapturedTurn }
  | { kind: "recover" }
  | null;

interface TurnState {
  session: unknown;
  sessionId: string;
  turn: number;
  userTexts: string[];
  assistantTexts: string[];
  memorySaveCalled: boolean;
}

interface SessionRef {
  session: unknown;
  sessionId: string;
}

const MESSAGE_SESSION_CAP = 512;
const ACTIVE_SESSION_CAP = 64;
const MEMORY_SAVE_TOOLS = new Set(["awiki_memory_save", "wiki_save"]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function numVal(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

/** 兼容真实 Session（getter id / header.id）与测试/命令上下文中的普通对象。 */
export function sessionIdOf(session: unknown): string {
  if (typeof session === "string") return session;
  if (!session || typeof session !== "object") return "";
  const obj = session as Record<string, unknown>;
  try {
    if (typeof obj.id === "string" && obj.id.length > 0) return obj.id;
  } catch {
    /* getter 抛错按缺失处理 */
  }
  try {
    const header = obj.header;
    if (isRecord(header) && typeof header.id === "string" && header.id.length > 0) return header.id;
  } catch {
    /* ignore */
  }
  return "";
}

function messageIdOf(message: unknown): string {
  return isRecord(message) && typeof message.id === "string" && message.id.length > 0
    ? message.id
    : "";
}

function reasonKindOf(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (isRecord(raw) && typeof raw.kind === "string") return raw.kind;
  return "";
}

export class TurnCaptureTracker {
  private readonly messageSessions = new Map<string, SessionRef>();
  private readonly activeTurns = new Map<string, TurnState>();

  /** 记录消息归属（LRU 上界）：agent/inbox/spliced 与 user/message 都会调用。 */
  rememberMessage(id: string, session: unknown, sessionId: string): void {
    if (!id) return;
    const ref: SessionRef = { session, sessionId: sessionId || sessionIdOf(session) || "unknown" };
    this.messageSessions.delete(id);
    this.messageSessions.set(id, ref);
    if (this.messageSessions.size > MESSAGE_SESSION_CAP) {
      const oldest = this.messageSessions.keys().next().value;
      if (typeof oldest === "string") this.messageSessions.delete(oldest);
    }
  }

  /** 从 pre-step 的 claimed messages 反查会话对象与会话 id（真实宿主载荷不含 session）。 */
  resolveSession(messages: unknown): SessionRef | null {
    if (!Array.isArray(messages)) return null;
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const id = messageIdOf(messages[i]);
      if (!id) continue;
      const hit = this.messageSessions.get(id);
      if (!hit) continue;
      // 刷新 LRU 顺序
      this.messageSessions.delete(id);
      this.messageSessions.set(id, hit);
      return hit;
    }
    return null;
  }

  /** 折叠一条真实或兼容形态的 session/event。 */
  observe(session: unknown, event: Record<string, unknown>): SessionCaptureAction {
    const type = strVal(event.type);
    if (!type) return null;
    const data = isRecord(event.data) ? event.data : {};
    const sid =
      sessionIdOf(session) || strVal(data.sessionId) || strVal(event.sessionId) || "unknown";
    switch (type) {
      case "turn/start": {
        const turn = numVal(data.turn ?? event.turn) ?? 0;
        this.setActive({
          session,
          sessionId: sid,
          turn,
          userTexts: [],
          assistantTexts: [],
          memorySaveCalled: false,
        });
        return null;
      }
      case "agent/inbox/spliced": {
        const inserted = data.inserted;
        if (Array.isArray(inserted)) {
          for (const item of inserted) {
            const id = messageIdOf(item);
            if (id) this.rememberMessage(id, session, sid);
          }
        }
        return null;
      }
      case "user/message": {
        const nested = isRecord(data.message) && typeof data.message.role === "string";
        const message = nested ? (data.message as Record<string, unknown>) : data;
        const id = messageIdOf(message);
        if (id) this.rememberMessage(id, session, sid);
        const kind = sourceKindOf(message);
        if (kind && kind !== "user" && kind !== "user/message") return null;
        const text = extractText(message.content ?? message.text).trim();
        if (!text) return null;
        const state = this.ensureActive(session, sid, numVal(data.turn ?? event.turn) ?? 0);
        state.userTexts.push(text);
        return null;
      }
      case "assistant/message": {
        const message = isRecord(data.message)
          ? data.message
          : isRecord(data) && data.role === "assistant"
            ? data
            : undefined;
        if (!message) return null;
        const text = extractText(message.content).trim();
        if (!text) return null;
        const state = this.ensureActive(session, sid, numVal(data.turn ?? event.turn) ?? 0);
        state.assistantTexts.push(text);
        return null;
      }
      case "tool/call": {
        const name = strVal(data.name ?? data.toolName);
        if (!MEMORY_SAVE_TOOLS.has(name)) return null;
        const state = this.ensureActive(session, sid, numVal(data.turn ?? event.turn) ?? 0);
        state.memorySaveCalled = true;
        return null;
      }
      case "turn/end":
        return this.onTurnEnd(session, sid, event, data);
      default:
        return null;
    }
  }

  private setActive(state: TurnState): void {
    const key = state.sessionId || "unknown";
    this.activeTurns.delete(key);
    this.activeTurns.set(key, state);
    if (this.activeTurns.size > ACTIVE_SESSION_CAP) {
      const oldest = this.activeTurns.keys().next().value;
      if (typeof oldest === "string") this.activeTurns.delete(oldest);
    }
  }

  private ensureActive(session: unknown, sid: string, turn: number): TurnState {
    const key = sid || "unknown";
    const existing = this.activeTurns.get(key);
    if (existing && (turn === 0 || existing.turn === 0 || existing.turn === turn)) return existing;
    const state: TurnState = {
      session,
      sessionId: sid,
      turn,
      userTexts: [],
      assistantTexts: [],
      memorySaveCalled: false,
    };
    this.setActive(state);
    return state;
  }

  private onTurnEnd(
    session: unknown,
    sid: string,
    event: Record<string, unknown>,
    data: Record<string, unknown>,
  ): SessionCaptureAction {
    const turn = numVal(data.turn ?? event.turn) ?? 0;
    const state = this.activeTurns.get(sid);
    const matching =
      state && (turn === 0 || state.turn === 0 || state.turn === turn) ? state : undefined;
    if (state && (turn === 0 || state.turn === 0 || state.turn === turn))
      this.activeTurns.delete(sid);
    const reason = reasonKindOf(data.reason);
    if (reason === "interrupted" || reason === "aborted" || reason === "cancelled") {
      return { kind: "recover" };
    }
    if (reason !== "completed" && reason !== "max-tokens") return null;
    const directUser = strVal(data.userText).trim();
    const directAssistant = strVal(data.assistantText).trim();
    const userText = directUser || matching?.userTexts.join("\n").trim() || "";
    const assistantText = directAssistant || matching?.assistantTexts.join("\n").trim() || "";
    if (!userText && !assistantText) return null;
    const effectiveTurn = turn || matching?.turn || 0;
    const seq = numVal(event.seq ?? data.seq) ?? effectiveTurn;
    return {
      kind: "capture",
      payload: {
        session: matching?.session ?? session,
        sessionId: sid,
        turn: effectiveTurn,
        seq,
        userText,
        assistantText,
        memorySaveCalled: data.memorySaveCalled === true || matching?.memorySaveCalled === true,
      },
    };
  }
}
