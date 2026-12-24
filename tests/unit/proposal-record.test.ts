/**
 * 提案记录纯校验器单测：白名单投影、kbId 冲突拒绝、合法性校验与过期口径。
 */
import { describe, expect, it } from "vite-plus/test";
import {
  isProposalExpired,
  parseProposalRecord,
  proposalKbId,
} from "../../src/shared/proposal-record";
import type { ProposalRecord } from "../../src/contracts/ports";
import { MAX_PAGE_BYTES } from "../../src/contracts/constants";

const ID = "p-abcdef123456";

function validRecord(overrides: Partial<ProposalRecord> = {}): Record<string, unknown> {
  const base: ProposalRecord = {
    proposalId: ID,
    kind: "page",
    targetPageId: "concept-demo",
    baseSha256: null,
    patch: {
      operation: "create",
      title: "演示",
      type: "concept",
      aliases: ["a"],
      tags: ["t"],
      summary: "摘要",
      body: "正文",
      sources: ["[[a]]"],
      kbId: "general",
    },
    sources: ["[[a]]"],
    summary: "摘要",
    origin: "compile",
    originRef: "ref-1",
    status: "pending",
    createdAt: "2026-12-24T00:00:00.000Z",
    expiresAt: "2026-12-31T00:00:00.000Z",
    kbId: "general",
  };
  return { ...base, ...overrides } as unknown as Record<string, unknown>;
}

describe("parseProposalRecord", () => {
  it("projects only whitelisted fields and drops unknown keys", () => {
    const raw = validRecord();
    raw.extra = "drop-me";
    (raw.patch as Record<string, unknown>).extra = "drop-me-too";
    const parsed = parseProposalRecord(raw, ID);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect("extra" in parsed.record).toBe(false);
    expect("extra" in parsed.record.patch).toBe(false);
    expect(parsed.record.proposalId).toBe(ID);
    expect(parsed.record.patch.kbId).toBe("general");
    expect(proposalKbId(parsed.record)).toBe("general");
  });

  it("rejects id mismatch, invalid enums and kbId conflicts", () => {
    expect(parseProposalRecord(validRecord(), "p-other12345").ok).toBe(false);
    expect(parseProposalRecord(validRecord({ status: "weird" as never }), ID)).toMatchObject({
      ok: false,
      detail: expect.stringContaining("status"),
    });
    expect(
      parseProposalRecord(
        validRecord({
          kbId: "project",
          patch: { ...(validRecord().patch as object), kbId: "experience" },
        } as never),
        ID,
      ),
    ).toMatchObject({ ok: false, detail: expect.stringContaining("kbId 冲突") });
  });

  it("rejects oversized bodies and malformed applicability", () => {
    const rawPatch = { ...(validRecord().patch as Record<string, unknown>) };
    expect(
      parseProposalRecord(
        validRecord({ patch: { ...rawPatch, body: "x".repeat(MAX_PAGE_BYTES + 1) } as never }),
        ID,
      ).ok,
    ).toBe(false);
    expect(
      parseProposalRecord(
        validRecord({ patch: { ...rawPatch, appliesTo: { kind: "bad" } } as never }),
        ID,
      ).ok,
    ).toBe(false);
  });
});

describe("proposal expiry semantics", () => {
  it("treats invalid expiresAt as expired and honors <= boundary", () => {
    const parsed = parseProposalRecord(validRecord({ expiresAt: "not-a-date" }), ID);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(isProposalExpired(parsed.record, Date.now())).toBe(true);
    const boundary = parseProposalRecord(
      validRecord({ expiresAt: "2026-12-31T00:00:00.000Z" }),
      ID,
    );
    if (boundary.ok) {
      expect(isProposalExpired(boundary.record, Date.parse("2026-12-31T00:00:00.000Z"))).toBe(true);
      expect(isProposalExpired(boundary.record, Date.parse("2026-12-30T23:59:59.999Z"))).toBe(
        false,
      );
    }
  });
});
