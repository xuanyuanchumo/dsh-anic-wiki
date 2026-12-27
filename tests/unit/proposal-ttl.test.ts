/**
 * 提案 TTL 统一口径单测：配置归一化、编译器与捕获队列注入、非正/非法值回退。
 */
import { describe, expect, it } from "vite-plus/test";
import { CompilerEngine } from "../../src/engines/compiler";
import { buildDailyProposal } from "../../src/engines/capture-queue";
import { proposalExpiresAt, normalizeProposalTtlDays } from "../../src/shared/proposal-ttl";
import type { ProposalRecord, QueueItem, WikiStore } from "../../src/contracts/ports";
import type { ProposalStore } from "../../src/stores/proposal-store";

const NOW = new Date("2026-12-24T08:00:00.000Z");

describe("proposal TTL shared helper", () => {
  it("normalizes configured days to 1..365 with default fallback", () => {
    expect(normalizeProposalTtlDays(undefined)).toBe(7);
    expect(normalizeProposalTtlDays(Number.NaN)).toBe(7);
    expect(normalizeProposalTtlDays(Number.POSITIVE_INFINITY)).toBe(7);
    expect(normalizeProposalTtlDays(0)).toBe(1);
    expect(normalizeProposalTtlDays(-5)).toBe(1);
    expect(normalizeProposalTtlDays(30.9)).toBe(30);
    expect(normalizeProposalTtlDays(999)).toBe(365);
  });

  it("computes expiresAt from configured days", () => {
    expect(proposalExpiresAt(NOW, 30)).toBe("2027-01-23T08:00:00.000Z");
    expect(proposalExpiresAt(NOW, -1)).toBe("2026-12-25T08:00:00.000Z");
    expect(proposalExpiresAt(NOW, undefined)).toBe("2026-12-31T08:00:00.000Z");
  });
});

describe("proposal generators honor governance TTL", () => {
  it("capture queue daily proposal accepts configured ttlDays", () => {
    const item: QueueItem = {
      key: "k1",
      sessionHash: "s1",
      turn: 1,
      seq: 1,
      state: "pending",
      attempts: 0,
      reason: "eligible",
      enqueuedAt: NOW.toISOString(),
      userText: "u",
      assistantText: "a",
    };
    expect(buildDailyProposal(item, NOW, null, undefined, 30).expiresAt).toBe(
      "2027-01-23T08:00:00.000Z",
    );
    expect(buildDailyProposal(item, NOW, null, undefined, undefined).expiresAt).toBe(
      "2026-12-31T08:00:00.000Z",
    );
  });

  it("compiler engine reads proposalTtlDays getter on each compile", async () => {
    const saved: ProposalRecord[] = [];
    let ttl = 30;
    const wiki = {
      listPages: async () => [],
      readIndex: async () => "# Index\n",
    } as unknown as WikiStore;
    const compiler = new CompilerEngine({
      wiki,
      proposals: {
        save: async (p: ProposalRecord) => {
          saved.push(p);
        },
      } as unknown as ProposalStore,
      now: () => NOW,
      idFactory: (prefix) => `${prefix}-1`,
      proposalTtlDays: () => ttl,
    });
    const first = await compiler.compile({
      title: "TTL Test",
      summary: "正文内容",
      type: "query",
    });
    expect(first.ok).toBe(true);
    expect(saved[0]?.expiresAt).toBe("2027-01-23T08:00:00.000Z");
    ttl = 3;
    const second = await compiler.compile({
      title: "TTL Test 2",
      summary: "正文内容",
      type: "query",
    });
    expect(second.ok).toBe(true);
    expect(saved[1]?.expiresAt).toBe("2026-12-27T08:00:00.000Z");
  });
});
