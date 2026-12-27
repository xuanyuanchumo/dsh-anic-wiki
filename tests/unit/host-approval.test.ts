/**
 * 审批适配器契约测试：真实 DSH ApprovalService 形状、旧测试服务兼容与失败关闭。
 */
import { describe, expect, it } from "vite-plus/test";
import {
  ApprovalAdapter,
  normalizeApproval,
  type ApprovalRequest,
} from "../../src/host/approval-adapter";

const baseReq: ApprovalRequest = {
  proposalId: "p-123",
  title: "页面标题",
  targetPageId: "demo-page",
  operation: "create",
  origin: "compile",
  summary: "摘要",
};

function ctxWith(service: unknown) {
  return { get: (name: string) => (name === "approval" ? service : undefined) };
}

describe("approval adapter", () => {
  it("normalizes real DSH outcomes and legacy shapes", () => {
    expect(normalizeApproval("allowed-once")).toBe("approved");
    expect(normalizeApproval("allowed_once")).toBe("approved");
    expect(normalizeApproval("rejected")).toBe("denied");
    expect(normalizeApproval("denied")).toBe("denied");
    // 宿主闭合词表含 'cancelled'：用户主动取消属"本次写入未通过"，
    // 若归为 unavailable 会被误报成"审批服务不可用"并让提案永久 pending。
    expect(normalizeApproval("cancelled")).toBe("denied");
    expect(normalizeApproval("canceled")).toBe("denied");
    expect(normalizeApproval("unavailable")).toBe("unavailable");
    expect(normalizeApproval({ outcome: "allowed-once" })).toBe("approved");
    expect(normalizeApproval({ status: "approved" })).toBe("approved");
    expect(normalizeApproval(null)).toBe("unavailable");
  });

  it("passes DSH request fields with live agent and call identity when service matches real contract", async () => {
    let received: Record<string, unknown> | undefined;
    const agent = { session: { id: "sess-1" } };
    const service = {
      setPolicy: () => undefined,
      request: async (req: Record<string, unknown>) => {
        received = req;
        return "allowed-once";
      },
    };
    const adapter = new ApprovalAdapter(ctxWith(service));
    expect(adapter.available()).toBe(true);
    const signal = new AbortController().signal;
    const outcome = await adapter.request(baseReq, {
      agent,
      name: "awiki_compile",
      callId: "call-42",
      signal,
    });
    expect(outcome).toBe("approved");
    expect(received?.agent).toBe(agent);
    expect(received?.toolName).toBe("awiki_compile");
    expect(received?.callId).toBe("call-42");
    expect(received?.proposalId).toBe("p-123");
    expect(received?.targetPageId).toBe("demo-page");
    expect(received?.reason).toContain("p-123");
    expect(received?.displayReason).toBe(received?.reason);
    expect(received?.signal).toBe(signal);
  });

  it("fails closed without a live agent for a real DSH approval service", async () => {
    let called = 0;
    const service = {
      setPolicy: () => undefined,
      request: async () => {
        called += 1;
        return "allowed-once";
      },
    };
    const adapter = new ApprovalAdapter(ctxWith(service));
    expect(await adapter.request(baseReq)).toBe("unavailable");
    expect(await adapter.request(baseReq, {})).toBe("unavailable");
    expect(called).toBe(0);
  });

  it("keeps legacy test services working and returns unavailable on missing/throwing service", async () => {
    let received: unknown;
    const legacy = {
      request: async (req: unknown) => {
        received = req;
        return "approved";
      },
    };
    const adapter = new ApprovalAdapter(ctxWith(legacy));
    expect(await adapter.request(baseReq)).toBe("approved");
    expect(received).toBe(baseReq);

    const warnings: string[] = [];
    const throwing = new ApprovalAdapter(
      ctxWith({ request: async () => Promise.reject(new Error("boom")) }),
      {
        warn: (m) => warnings.push(m),
      },
    );
    expect(await throwing.request(baseReq)).toBe("unavailable");
    expect(warnings.some((w) => w.includes("boom"))).toBe(true);

    expect(new ApprovalAdapter(ctxWith(undefined)).available()).toBe(false);
    expect(await new ApprovalAdapter(ctxWith(undefined)).request(baseReq)).toBe("unavailable");
  });
});
