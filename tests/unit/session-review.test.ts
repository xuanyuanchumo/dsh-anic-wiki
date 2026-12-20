/**
 * Phase 2A 会话复盘引擎与提案构建单测：跨会话聚类、适用性/置信度、脱敏、候选校验、四态建议与页面校验闭环。
 */
import { describe, expect, it } from "vite-plus/test";
import {
  buildReviewCandidates,
  reviewTerms,
  validateReviewCandidate,
  type ReviewCandidate,
  type ReviewSessionDigest,
} from "../../src/engines/session-review";
import { buildSessionReviewProposals } from "../../src/engines/session-review-proposal";
import { validatePageDraft } from "../../src/engines/compiler-validation";
import type { PageRecord, ProposalRecord } from "../../src/contracts/ports";

const HASH_A = "a1b2c3d4e5f60718";
const HASH_B = "1122334455667788";
const HASH_C = "9988776655443322";

const PROBLEM_1 = "Node 20 安装 better-sqlite3 时出现 gyp ERR 编译失败，如何修复依赖构建？";
const SOLUTION_1 =
  "修复步骤：升级到 Node 20.11 并重新运行 npm rebuild better-sqlite3，确认 Python 3.12 环境后重新编译。";
const PROBLEM_2 = "Node 20 下安装 better-sqlite3 报 gyp ERR 编译失败，想修复这个构建依赖问题？";
const SOLUTION_2 =
  "解决方案：先升级 Node 到 20.11，清理构建缓存，再执行 npm rebuild better-sqlite3 修复原生依赖。";

function session(
  hash: string,
  createdAt: number,
  problem: string,
  solution: string,
): ReviewSessionDigest {
  return {
    sessionIdHash: hash,
    createdAt,
    events: [
      { role: "user", text: problem },
      { role: "assistant", text: solution },
    ],
  };
}

function candidate(overrides: Partial<ReviewCandidate> = {}): ReviewCandidate {
  return {
    candidateId: "0123456789abcdef",
    problem: PROBLEM_1,
    solution: SOLUTION_1,
    applicability: { language: "node", versionRange: "20" },
    confidence: "medium",
    evidenceSessionIds: [HASH_A, HASH_B],
    similarity: 0.72,
    sessionCount: 2,
    ...overrides,
  };
}

function existingPage(overrides: Partial<PageRecord> = {}): PageRecord {
  return {
    pageId: "exp-existing",
    title: "Node better-sqlite3 构建失败修复",
    type: "concept",
    aliases: [],
    tags: [],
    summary: "Node 20 安装 better-sqlite3 编译失败时的修复步骤",
    body: "## Key Facts\n",
    sources: [`session:${HASH_A}`, `session:${HASH_B}`],
    updated: "2026-12-01T00:00:00.000Z",
    contentHash: "0".repeat(64),
    sha256: "1".repeat(64),
    kbId: "experience",
    appliesTo: { language: "node", versionRange: "20" },
    ...overrides,
  };
}

describe("session review deterministic extraction", () => {
  it("clusters shared problem terms across two ended sessions and infers applicability", () => {
    const result = buildReviewCandidates([
      session(HASH_A, 1000, PROBLEM_1, SOLUTION_1),
      session(HASH_B, 2000, PROBLEM_2, SOLUTION_2),
    ]);
    expect(result.candidates).toHaveLength(1);
    const c = result.candidates[0]!;
    expect(c.evidenceSessionIds).toEqual([HASH_B, HASH_A].sort());
    expect(c.sessionCount).toBe(2);
    expect(c.applicability).toEqual({ language: "node", versionRange: "20" });
    expect(["low", "medium", "high"]).toContain(c.confidence);
    expect(c.problem).toContain("better-sqlite3");
    expect(c.solution).toContain("better-sqlite3");
    expect(c.candidateId).toMatch(/^[a-f0-9]{16}$/);
    expect(validateReviewCandidate(c)).toBeUndefined();
  });

  it("is deterministic regardless of input order and drops single-session clusters", () => {
    const one = buildReviewCandidates([
      session(HASH_A, 1000, PROBLEM_1, SOLUTION_1),
      session(HASH_B, 2000, PROBLEM_2, SOLUTION_2),
    ]);
    const two = buildReviewCandidates([
      session(HASH_B, 2000, PROBLEM_2, SOLUTION_2),
      session(HASH_A, 1000, PROBLEM_1, SOLUTION_1),
    ]);
    expect(two.candidates[0]!.candidateId).toBe(one.candidates[0]!.candidateId);
    const single = buildReviewCandidates([session(HASH_A, 1000, PROBLEM_1, SOLUTION_1)]);
    expect(single.candidates).toHaveLength(0);
    expect(single.rejected.some((r) => r.reason === "single_session_cluster")).toBe(true);
  });

  it("does not merge different languages or invalid session hashes", () => {
    const py = session(
      HASH_B,
      2000,
      "Python 3.12 安装 better-sqlite3 时出现 gyp ERR 编译失败，如何修复依赖构建？",
      SOLUTION_2,
    );
    const cross = buildReviewCandidates([session(HASH_A, 1000, PROBLEM_1, SOLUTION_1), py]);
    expect(cross.candidates).toHaveLength(0);
    const invalid = buildReviewCandidates([
      session("not-a-hash", 1000, PROBLEM_1, SOLUTION_1),
      session(HASH_B, 2000, PROBLEM_2, SOLUTION_2),
    ]);
    expect(invalid.candidates).toHaveLength(0);
  });

  it("redacts emails, phones, secrets and user paths in candidate text", () => {
    const sensitive =
      " 联系 dev@example.com 或 13812345678，密钥 sk-abcdefgh1234，路径 C:\\Users\\alice\\proj";
    const result = buildReviewCandidates([
      session(HASH_A, 1000, PROBLEM_1 + sensitive, SOLUTION_1),
      session(HASH_B, 2000, PROBLEM_2 + sensitive, SOLUTION_2),
    ]);
    const c = result.candidates[0]!;
    const combined = `${c.problem}\n${c.solution}`;
    expect(combined).not.toContain("dev@example.com");
    expect(combined).not.toContain("13812345678");
    expect(combined).not.toContain("sk-abcdefgh1234");
    expect(combined).not.toContain("alice");
    expect(c.problem).toContain("[email]");
    expect(c.problem).toContain("[phone]");
    expect(c.problem).toContain("[secret]");
    expect(c.problem).toContain("[path]");
  });

  it("omits versionRange when evidence sessions mention different versions", () => {
    const other = session(
      HASH_B,
      2000,
      PROBLEM_2.replace("Node 20", "Node 22"),
      SOLUTION_2.replaceAll("20.11", "22.5"),
    );
    const result = buildReviewCandidates([session(HASH_A, 1000, PROBLEM_1, SOLUTION_1), other]);
    expect(result.candidates[0]!.applicability).toEqual({ language: "node" });
  });

  it("extracts ASCII words and CJK bigrams while filtering stop terms", () => {
    const terms = reviewTerms("如何修复 Node.js 的 better-sqlite3 编译失败");
    expect(terms.has("如何")).toBe(false);
    expect(terms.has("node")).toBe(true);
    expect(terms.has("better-sqlite3")).toBe(true);
    expect(terms.has("修复")).toBe(true);
  });

  it("validates mandatory candidate fields", () => {
    expect(validateReviewCandidate(candidate())).toBeUndefined();
    expect(validateReviewCandidate(candidate({ evidenceSessionIds: [HASH_A, HASH_A] }))).toBe(
      "insufficient_evidence_sessions",
    );
    expect(validateReviewCandidate(candidate({ evidenceSessionIds: [HASH_A, "zzzz"] }))).toBe(
      "invalid_session_hash",
    );
    expect(validateReviewCandidate(candidate({ applicability: {} }))).toBe("missing_applicability");
    expect(validateReviewCandidate(candidate({ confidence: "certain" as never }))).toBe(
      "invalid_confidence",
    );
    expect(validateReviewCandidate(candidate({ problem: "短" }))).toBe("problem_too_short");
    expect(validateReviewCandidate(candidate({ solution: "太短" }))).toBe("solution_too_short");
  });
});

describe("session review proposal builder", () => {
  const now = "2026-12-20T00:00:00.000Z";
  const expires = "2026-12-27T00:00:00.000Z";

  it("builds a review page proposal with session refs that passes page validation", async () => {
    const c = candidate();
    const drafts = buildSessionReviewProposals({
      candidates: [c],
      existingPages: [],
      existingProposals: [],
      nowIso: now,
      expiresAt: expires,
    });
    expect(drafts).toHaveLength(1);
    const draft = drafts[0]!;
    expect(draft.suggestion).toBe("NEW");
    expect(draft.dedupe).toBe(false);
    const p = draft.proposal;
    expect(p.origin).toBe("session_review");
    expect(p.originRef).toBe(`session_review:${c.candidateId}`);
    expect(p.kind).toBe("page");
    expect(p.targetPageId).toBe(`exp-${c.candidateId}`);
    expect(p.kbId).toBe("experience");
    expect(p.patch.kbId).toBe("experience");
    expect(p.patch.type).toBe("concept");
    expect(p.sources).toEqual([`session:${HASH_A}`, `session:${HASH_B}`]);
    expect(p.patch.appliesTo).toEqual({ language: "node", versionRange: "20" });
    expect(p.patch.tags).toContain("session-review");
    for (const section of [
      "## Problem",
      "## Solution",
      "## Key Facts",
      "## Applicability",
      "## Related Pages",
      "## Related Sources",
    ]) {
      expect(p.patch.body).toContain(section);
    }
    const issues = await validatePageDraft(
      {
        pageId: p.targetPageId,
        title: p.patch.title,
        type: p.patch.type,
        aliases: p.patch.aliases,
        tags: p.patch.tags,
        summary: p.patch.summary,
        body: p.patch.body,
        sources: p.patch.sources,
        appliesTo: p.patch.appliesTo,
      },
      {
        allPageIds: [p.targetPageId],
        indexContent: `[[${p.targetPageId}]]`,
      },
    );
    expect(issues).toEqual([]);
  });

  it("neutralizes markdown headings and wikilinks injected by session text", async () => {
    const c = candidate({
      problem: "## Injected\nNode 20 [[missing-page]] 安装 better-sqlite3 编译失败，如何修复？",
      solution: "修复 [[evil]] 步骤：升级 Node 20.11 后重建 better-sqlite3 并删除 ]] 引用。",
    });
    const drafts = buildSessionReviewProposals({
      candidates: [c],
      existingPages: [],
      existingProposals: [],
      nowIso: now,
      expiresAt: expires,
    });
    const p = drafts[0]!.proposal;
    expect(p.patch.title).not.toContain("[[");
    expect(p.patch.body).not.toContain("[[missing-page]]");
    expect(p.patch.body).not.toContain("[[evil]]");
    expect(p.patch.body).not.toContain("\n## Injected");
    const issues = await validatePageDraft(
      {
        pageId: p.targetPageId,
        title: p.patch.title,
        type: p.patch.type,
        aliases: p.patch.aliases,
        tags: p.patch.tags,
        summary: p.patch.summary,
        body: p.patch.body,
        sources: p.patch.sources,
      },
      { allPageIds: [p.targetPageId], indexContent: `[[${p.targetPageId}]]` },
    );
    expect(issues.filter((i) => i.errorType === "dangling_link")).toEqual([]);
  });

  it("suggests MERGE for a related experience page, UPDATE for same page id, IGNORE for duplicate", () => {
    const c = candidate();
    const merge = buildSessionReviewProposals({
      candidates: [c],
      existingPages: [existingPage()],
      existingProposals: [],
      nowIso: now,
      expiresAt: expires,
    })[0]!;
    expect(merge.suggestion).toBe("MERGE");
    expect(merge.relatedPageIds).toContain("exp-existing");
    expect(merge.proposal.patch.body).toContain("[[exp-existing]]");

    const targetId = `exp-${c.candidateId}`;
    const update = buildSessionReviewProposals({
      candidates: [c],
      existingPages: [existingPage({ pageId: targetId, sources: [`session:${HASH_C}`] })],
      existingProposals: [],
      nowIso: now,
      expiresAt: expires,
    })[0]!;
    expect(update.suggestion).toBe("UPDATE");

    const covered = buildSessionReviewProposals({
      candidates: [c],
      existingPages: [existingPage({ pageId: targetId })],
      existingProposals: [],
      nowIso: now,
      expiresAt: expires,
    })[0]!;
    expect(covered.suggestion).toBe("IGNORE");
    expect(covered.dedupe).toBe(true);
    expect(covered.dedupeReason).toBe("already_covered");

    const prior = {
      proposalId: "p-prior",
      kind: "page",
      targetPageId: targetId,
      baseSha256: null,
      patch: buildSessionReviewProposals({
        candidates: [c],
        existingPages: [],
        existingProposals: [],
        nowIso: now,
        expiresAt: expires,
      })[0]!.proposal.patch,
      sources: c.evidenceSessionIds.map((h) => `session:${h}`),
      summary: "prior",
      origin: "session_review",
      originRef: `session_review:${c.candidateId}`,
      status: "pending",
      createdAt: now,
      expiresAt: expires,
    } satisfies ProposalRecord;
    const duplicate = buildSessionReviewProposals({
      candidates: [c],
      existingPages: [],
      existingProposals: [prior],
      nowIso: now,
      expiresAt: expires,
    })[0]!;
    expect(duplicate.suggestion).toBe("IGNORE");
    expect(duplicate.dedupe).toBe(true);
    expect(duplicate.dedupeReason).toBe("duplicate_pending_or_committed");
  });
});
