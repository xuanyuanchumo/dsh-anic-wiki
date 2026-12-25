/**
 * 会话事件载荷契约与归一化：把真实 (session, event) 与旧合成载荷归一为 {session, event}。
 * 边界：纯函数/纯类型，不触碰宿主状态、不写文件。
 * 质量属性：FR-01/02、COMPAT-02、MNT-01。
 */
import { isRecord } from "./session-capture";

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

/** 归一化事件回调参数：真实宿主是 (session, event)，兼容旧合成载荷 (eventWithSession)。 */
export function extractSessionEvent(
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
