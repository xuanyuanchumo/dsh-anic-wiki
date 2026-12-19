/**
 * 真实 DSH session/event 折叠状态机测试：inbox 映射、消息聚合、工具调用识别、终态与中断恢复。
 */
import { describe, expect, it } from "vite-plus/test";
import { TurnCaptureTracker, sessionIdOf } from "../../src/host/session-capture";

function makeSession(id: string) {
  return {
    get id() {
      return id;
    },
    header: { id },
  };
}

const userMessage = (id: string, text: string) => ({
  id,
  role: "user",
  source: { kind: "user" },
  content: [{ type: "text", text }],
});

describe("TurnCaptureTracker", () => {
  it("maps inbox message ids to sessions for pre-step resolution", () => {
    const tracker = new TurnCaptureTracker();
    const session = makeSession("sess-real");
    const msg = userMessage("m-1", "问题");
    tracker.observe(session, {
      type: "agent/inbox/spliced",
      seq: 1,
      data: { target: "next-turn", start: 0, inserted: [msg] },
    });
    const ref = tracker.resolveSession([{ id: "other" }, msg]);
    expect(ref?.sessionId).toBe("sess-real");
    expect(ref?.session).toBe(session);
    expect(tracker.resolveSession([{ id: "missing" }])).toBeNull();
    expect(sessionIdOf({ header: { id: "header-id" } })).toBe("header-id");
    expect(sessionIdOf("raw-id")).toBe("raw-id");
    expect(sessionIdOf(null)).toBe("");
  });

  it("folds turn lifecycle into one captured turn with assistant text and memory-save flag", () => {
    const tracker = new TurnCaptureTracker();
    const session = makeSession("sess-real");
    const msg = userMessage("m-1", "原始问题");
    expect(tracker.observe(session, { type: "turn/start", data: { turn: 2 } })).toBeNull();
    tracker.observe(session, { type: "user/message", data: msg });
    tracker.observe(session, {
      type: "user/message",
      data: {
        id: "m-inject",
        role: "user",
        source: { kind: "plugin:anic-wiki/recall" },
        content: [{ type: "text", text: "<anic-wiki-recall>内部注入</anic-wiki-recall>" }],
      },
    });
    tracker.observe(session, {
      type: "assistant/message",
      data: {
        turn: 2,
        step: 1,
        message: { role: "assistant", content: [{ type: "text", text: "第一段" }] },
      },
    });
    tracker.observe(session, {
      type: "tool/call",
      data: { turn: 2, step: 1, callId: "call-1", name: "wiki_save", arguments: {} },
    });
    tracker.observe(session, {
      type: "assistant/message",
      data: {
        turn: 2,
        step: 2,
        message: { role: "assistant", content: [{ type: "text", text: "第二段" }] },
      },
    });
    const action = tracker.observe(session, {
      type: "turn/end",
      seq: 9,
      data: { turn: 2, reason: { kind: "completed" } },
    });
    expect(action).toMatchObject({
      kind: "capture",
      payload: {
        session,
        sessionId: "sess-real",
        turn: 2,
        seq: 9,
        userText: "原始问题",
        assistantText: "第一段\n第二段",
        memorySaveCalled: true,
      },
    });
  });

  it("handles max-tokens capture, aborted recovery, and failed turns without capture", () => {
    const tracker = new TurnCaptureTracker();
    const session = makeSession("sess-real");
    tracker.observe(session, { type: "turn/start", data: { turn: 3 } });
    tracker.observe(session, { type: "user/message", data: userMessage("m-2", "继续") });
    const aborted = tracker.observe(session, {
      type: "turn/end",
      seq: 10,
      data: { turn: 3, reason: { kind: "aborted", reason: "user" } },
    });
    expect(aborted).toEqual({ kind: "recover" });

    tracker.observe(session, { type: "turn/start", data: { turn: 4 } });
    tracker.observe(session, { type: "user/message", data: userMessage("m-3", "长输出") });
    tracker.observe(session, {
      type: "assistant/message",
      data: {
        turn: 4,
        step: 1,
        message: { role: "assistant", content: [{ type: "text", text: "被截断的回答" }] },
      },
    });
    const maxTokens = tracker.observe(session, {
      type: "turn/end",
      seq: 12,
      data: { turn: 4, reason: { kind: "max-tokens" } },
    });
    expect(maxTokens).toMatchObject({
      kind: "capture",
      payload: { turn: 4, seq: 12, userText: "长输出", assistantText: "被截断的回答" },
    });

    tracker.observe(session, { type: "turn/start", data: { turn: 5 } });
    tracker.observe(session, { type: "user/message", data: userMessage("m-4", "失败") });
    expect(
      tracker.observe(session, {
        type: "turn/end",
        data: { turn: 5, reason: { kind: "error" } },
      }),
    ).toBeNull();
    expect(
      tracker.observe(session, {
        type: "turn/end",
        data: { turn: 5, reason: { kind: "completed" } },
      }),
    ).toBeNull();
  });

  it("supports legacy synthetic turn/end payloads and direct text fields", () => {
    const tracker = new TurnCaptureTracker();
    const legacySession = { id: "legacy-1" };
    const action = tracker.observe(legacySession, {
      type: "turn/end",
      seq: 7,
      turn: 2,
      data: {
        reason: "completed",
        userText: "旧载荷用户文本",
        assistantText: "旧载荷回答",
        memorySaveCalled: false,
      },
    });
    expect(action).toMatchObject({
      kind: "capture",
      payload: {
        sessionId: "legacy-1",
        turn: 2,
        seq: 7,
        userText: "旧载荷用户文本",
        assistantText: "旧载荷回答",
        memorySaveCalled: false,
      },
    });
    const interrupted = tracker.observe(legacySession, {
      type: "turn/end",
      data: { reason: "interrupted" },
    });
    expect(interrupted).toEqual({ kind: "recover" });
    expect(tracker.observe(legacySession, { type: "unknown/event" })).toBeNull();
    expect(tracker.observe(legacySession, {})).toBeNull();
  });
});
