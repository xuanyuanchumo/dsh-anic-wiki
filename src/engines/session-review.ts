/**
 * Phase 2A 确定性会话复盘候选生成器（纯函数，不访问宿主/网络/文件）。
 * 职责：从已脱敏的会话片段抽取 user→assistant 轮次，跨 ≥2 个不同会话按词项相似度聚类，
 *       产出结构化候选（problem/solution/applicability/confidence/evidenceSessionIds 哈希）。
 * 边界：仅用确定性启发式，不调用 LLM；缺语言适用性或共享词项不足的片段直接跳过；
 *       不信任输入会话 ID（只接受 16 位哈希），不生成原始会话 ID。
 * 失败模式：非法输入片段跳过并计入 rejected；空输入返回空候选列表。
 * 质量属性：FR-33、SEC-03、REL-04、PERF-01。
 */
import type { AppliesTo } from "../shared/applicability";
import { inferQueryContext, validateAppliesTo } from "../shared/applicability";
import { sha256Hex } from "../core/hash";
import { cleanSessionExperienceText } from "../core/knowledge-clean";
import { truncateSafe } from "../core/sanitize";

export const REVIEW_SESSION_WINDOW_DEFAULT = 3;
export const REVIEW_SESSION_WINDOW_MIN = 2;
export const REVIEW_SESSION_WINDOW_MAX = 20;
export const REVIEW_MAX_CANDIDATES = 3;

const MAX_TURNS_PER_SESSION = 6;
const MIN_PROBLEM_CHARS = 12;
const MIN_SOLUTION_CHARS = 30;
const MAX_PROBLEM_CHARS = 600;
const MAX_SOLUTION_CHARS = 1400;
const MIN_SHARED_TERMS = 3;
const MIN_SIMILARITY = 0.45;
const MAX_TERMS_PER_TURN = 80;
const SESSION_HASH_RE = /^[a-f0-9]{16}$/;

const STOP_TERMS = new Set(
  (
    "the and for with this that from have how what why can you are was not but use using please help error " +
    "如何 怎么 什么 可以 这个 那个 问题 使用 进行 需要 没有 我们 你们 他们 时候 出现 已经 因为 所以 但是 " +
    "如果 然后 这样 以及 一个 一下 这里 那里 现在 还是 就是 不是 请问"
  ).split(" "),
);

export interface ReviewEventDigest {
  role: "user" | "assistant";
  text: string;
}

export interface ReviewSessionDigest {
  /** 会话 ID 的 sha256 前 16 位（禁止原始 ID）。 */
  sessionIdHash: string;
  /** 会话创建时间（毫秒时间戳）；仅用于确定性排序与说明。 */
  createdAt: number;
  events: ReviewEventDigest[];
}

export type ReviewConfidence = "low" | "medium" | "high";

export interface ReviewCandidate {
  candidateId: string;
  problem: string;
  solution: string;
  applicability: AppliesTo;
  confidence: ReviewConfidence;
  /** 去重、排序后的会话 ID 哈希（≥2）。 */
  evidenceSessionIds: string[];
  similarity: number;
  sessionCount: number;
}

export interface ReviewRejected {
  reason: string;
  sessionCount: number;
}

export interface ReviewBuildResult {
  candidates: ReviewCandidate[];
  rejected: ReviewRejected[];
  turnsConsidered: number;
}

interface ReviewTurn {
  sessionIdHash: string;
  problem: string;
  solution: string;
  terms: Set<string>;
  language: string;
  version?: string;
}

interface ReviewCluster {
  language: string;
  turns: ReviewTurn[];
  sessionHashes: Set<string>;
}

function cleanText(raw: unknown, maxChars: number): string {
  if (typeof raw !== "string") return "";
  // 会话经验强清洗：脱敏 + 不可信边界净化 + 寒暄/角色前缀过滤 + 中立化 + 最小信息量质量门。
  const cleaned = cleanSessionExperienceText(raw, { maxChars }).text;
  return truncateSafe(cleaned.replace(/\s+/g, " ").trim(), maxChars, "…");
}

/** 生成匹配词项：ASCII 词（≥3 字符）+ CJK 二元组，过滤常见停用词，限制数量。 */
export function reviewTerms(text: string): Set<string> {
  const normalized = text.normalize("NFKC").toLowerCase();
  const out = new Set<string>();
  for (const match of normalized.matchAll(/[a-z][a-z0-9+#_-]{2,23}/g)) {
    const word = (match[0] ?? "").replace(/[._-]+$/g, "");
    if (word.length >= 3 && !STOP_TERMS.has(word)) out.add(word);
  }
  for (const match of normalized.matchAll(/[\u3400-\u9fff]+/g)) {
    const run = match[0] ?? "";
    for (let i = 0; i + 1 < run.length; i += 1) {
      const bigram = run.slice(i, i + 2);
      if (!STOP_TERMS.has(bigram)) out.add(bigram);
    }
  }
  return new Set(Array.from(out).slice(0, MAX_TERMS_PER_TURN));
}

function similarity(a: Set<string>, b: Set<string>): { shared: number; score: number } {
  if (a.size === 0 || b.size === 0) return { shared: 0, score: 0 };
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const term of small) if (large.has(term)) shared += 1;
  return { shared, score: shared / Math.sqrt(a.size * b.size) };
}

function inferTurnApplicability(
  problem: string,
  solution: string,
): { language: string; version?: string } | undefined {
  // 优先从用户问题推断，避免把助手回答中顺带提到的其它技术栈误当成本轮适用性。
  let ctx = inferQueryContext(problem);
  if (!ctx.language) ctx = inferQueryContext(`${problem} ${solution}`);
  if (!ctx.language) return undefined;
  const check = validateAppliesTo({
    language: ctx.language,
    ...(ctx.version ? { versionRange: ctx.version } : {}),
  });
  if (!check.ok || !check.value?.language) return undefined;
  return { language: check.value.language, ...(ctx.version ? { version: ctx.version } : {}) };
}

function extractTurns(digest: ReviewSessionDigest): ReviewTurn[] {
  const turns: ReviewTurn[] = [];
  let pendingProblem = "";
  let assistantParts: string[] = [];
  const flush = (): void => {
    const problem = pendingProblem;
    const solution = cleanText(assistantParts.join(" "), MAX_SOLUTION_CHARS);
    pendingProblem = "";
    assistantParts = [];
    if (problem.length < MIN_PROBLEM_CHARS || solution.length < MIN_SOLUTION_CHARS) return;
    const applicability = inferTurnApplicability(problem, solution);
    if (!applicability) return;
    const terms = reviewTerms(problem);
    if (terms.size < MIN_SHARED_TERMS) return;
    turns.push({
      sessionIdHash: digest.sessionIdHash,
      problem: truncateSafe(problem, MAX_PROBLEM_CHARS, "…"),
      solution,
      terms,
      language: applicability.language,
      ...(applicability.version ? { version: applicability.version } : {}),
    });
  };
  for (const event of digest.events.slice(-40)) {
    if (event.role === "user") {
      flush();
      pendingProblem = cleanText(event.text, MAX_PROBLEM_CHARS);
    } else if (event.role === "assistant" && pendingProblem) {
      const text = cleanText(event.text, MAX_SOLUTION_CHARS);
      if (text) assistantParts.push(text);
    }
  }
  flush();
  return turns.slice(-MAX_TURNS_PER_SESSION);
}

function solutionMarkerScore(turn: ReviewTurn): number {
  const text = turn.solution.toLowerCase();
  const markers = [
    "修复",
    "解决",
    "原因",
    "步骤",
    "方案",
    "配置",
    "改为",
    "升级",
    "安装",
    "启用",
    "fix",
    "solution",
    "install",
    "upgrade",
    "config",
    "enable",
  ];
  let score = 0;
  for (const marker of markers) if (text.includes(marker)) score += 2;
  return score + Math.min(text.length, 600) / 600;
}

function averageSimilarity(turns: ReviewTurn[]): number {
  let total = 0;
  let count = 0;
  for (let i = 0; i < turns.length; i += 1) {
    for (let j = i + 1; j < turns.length; j += 1) {
      total += similarity(turns[i]!.terms, turns[j]!.terms).score;
      count += 1;
    }
  }
  return count > 0 ? total / count : 0;
}

function sharedTerms(turns: ReviewTurn[]): string[] {
  if (turns.length === 0) return [];
  const first = turns[0]!.terms;
  const shared = Array.from(first).filter((term) => turns.every((t) => t.terms.has(term)));
  return shared.sort();
}

function confidenceOf(sessionCount: number, avg: number): ReviewConfidence {
  if (sessionCount >= 3 && avg >= 0.62) return "high";
  if (sessionCount >= 3 || (sessionCount >= 2 && avg >= 0.55)) return "medium";
  return "low";
}

/** 校验候选强制字段（供生成器与提案构建器复用）。 */
export function validateReviewCandidate(candidate: ReviewCandidate): string | undefined {
  if (!candidate.problem.trim() || candidate.problem.trim().length < 8) return "problem_too_short";
  if (!candidate.solution.trim() || candidate.solution.trim().length < 20)
    return "solution_too_short";
  const ids = candidate.evidenceSessionIds;
  if (ids.length < 2 || new Set(ids).size < 2) return "insufficient_evidence_sessions";
  if (ids.some((id) => !SESSION_HASH_RE.test(id))) return "invalid_session_hash";
  const check = validateAppliesTo(candidate.applicability);
  if (!check.ok || !check.value || Object.keys(check.value).length === 0) {
    return "missing_applicability";
  }
  if (!["low", "medium", "high"].includes(candidate.confidence)) return "invalid_confidence";
  return undefined;
}

function buildCandidateFromCluster(cluster: ReviewCluster): {
  candidate?: ReviewCandidate;
  reason?: string;
} {
  const turns = cluster.turns;
  if (cluster.sessionHashes.size < 2) return { reason: "insufficient_evidence_sessions" };
  const shared = sharedTerms(turns);
  if (shared.length < MIN_SHARED_TERMS) return { reason: "insufficient_shared_terms" };
  const sortedByRepresentative = [...turns].sort(
    (a, b) =>
      solutionMarkerScore(b) - solutionMarkerScore(a) ||
      b.solution.length - a.solution.length ||
      (a.sessionIdHash < b.sessionIdHash ? -1 : a.sessionIdHash > b.sessionIdHash ? 1 : 0),
  );
  const best = sortedByRepresentative[0]!;
  const versions = new Set(turns.map((t) => t.version).filter((v): v is string => Boolean(v)));
  const applicability: AppliesTo = {
    language: cluster.language,
    ...(versions.size === 1 ? { versionRange: Array.from(versions)[0]! } : {}),
  };
  const avg = averageSimilarity(turns);
  const candidate: ReviewCandidate = {
    candidateId: sha256Hex(`${cluster.language}|${shared.slice(0, 12).join(",")}`).slice(0, 16),
    problem: truncateSafe(best.problem, 260, "…"),
    solution: truncateSafe(best.solution, 520, "…"),
    applicability,
    confidence: confidenceOf(cluster.sessionHashes.size, avg),
    evidenceSessionIds: Array.from(cluster.sessionHashes).sort(),
    similarity: Math.round(avg * 1000) / 1000,
    sessionCount: cluster.sessionHashes.size,
  };
  const invalid = validateReviewCandidate(candidate);
  return invalid ? { reason: invalid } : { candidate };
}

/** 主入口：输入按时间倒序的会话摘要，输出确定性候选（最多 maxCandidates 条）。 */
export function buildReviewCandidates(
  sessions: readonly ReviewSessionDigest[],
  options: { maxCandidates?: number } = {},
): ReviewBuildResult {
  const maxCandidates = Math.max(1, Math.min(options.maxCandidates ?? REVIEW_MAX_CANDIDATES, 5));
  const rejected: ReviewRejected[] = [];
  const clusters: ReviewCluster[] = [];
  let turnsConsidered = 0;
  const sortedSessions = [...sessions]
    .filter((s) => SESSION_HASH_RE.test(s.sessionIdHash))
    .sort((a, b) => b.createdAt - a.createdAt || (a.sessionIdHash < b.sessionIdHash ? -1 : 1));
  for (const session of sortedSessions) {
    for (const turn of extractTurns(session)) {
      turnsConsidered += 1;
      let bestIndex = -1;
      let bestScore = 0;
      for (let i = 0; i < clusters.length; i += 1) {
        const cluster = clusters[i]!;
        if (cluster.language !== turn.language) continue;
        if (cluster.sessionHashes.has(turn.sessionIdHash)) continue;
        let score = 0;
        for (const existing of cluster.turns) {
          const sim = similarity(turn.terms, existing.terms);
          if (sim.shared >= MIN_SHARED_TERMS && sim.score > score) score = sim.score;
        }
        if (score >= MIN_SIMILARITY && score > bestScore) {
          bestIndex = i;
          bestScore = score;
        }
      }
      if (bestIndex >= 0) {
        const cluster = clusters[bestIndex]!;
        cluster.turns.push(turn);
        cluster.sessionHashes.add(turn.sessionIdHash);
      } else {
        clusters.push({
          language: turn.language,
          turns: [turn],
          sessionHashes: new Set([turn.sessionIdHash]),
        });
      }
    }
  }
  const byId = new Map<string, ReviewCandidate>();
  for (const cluster of clusters) {
    if (cluster.sessionHashes.size < 2) {
      rejected.push({ reason: "single_session_cluster", sessionCount: cluster.sessionHashes.size });
      continue;
    }
    const built = buildCandidateFromCluster(cluster);
    if (!built.candidate) {
      rejected.push({
        reason: built.reason ?? "invalid_candidate",
        sessionCount: cluster.sessionHashes.size,
      });
      continue;
    }
    const candidate = built.candidate;
    const existing = byId.get(candidate.candidateId);
    if (
      !existing ||
      candidate.sessionCount > existing.sessionCount ||
      (candidate.sessionCount === existing.sessionCount &&
        candidate.similarity > existing.similarity)
    ) {
      byId.set(candidate.candidateId, candidate);
    }
  }
  const rank: Record<ReviewConfidence, number> = { high: 3, medium: 2, low: 1 };
  const candidates = Array.from(byId.values())
    .sort(
      (a, b) =>
        rank[b.confidence] - rank[a.confidence] ||
        b.sessionCount - a.sessionCount ||
        b.similarity - a.similarity ||
        (a.candidateId < b.candidateId ? -1 : 1),
    )
    .slice(0, maxCandidates);
  return { candidates, rejected, turnsConsidered };
}
