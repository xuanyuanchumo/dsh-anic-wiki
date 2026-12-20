/**
 * 编译期证据要点抽取（核心算法 §8.1）。
 * 职责：把证据片段按行/列表/句读拆为 ≤12 条确定性要点，逐条保留来源映射与内容哈希引用。
 * 边界：纯函数；不访问宿主/索引；输出经净化与截断，摘要仅在无证据要点时兜底。
 * 失败模式：空证据/空内容返回空数组，由上层按摘要或校验失败处理。
 * 质量属性：FR-15、UP-07、SEC-06、MNT-02。
 */
import { sanitizeUntrusted, truncateSafe } from "../core/sanitize";

export const MAX_COMPILE_FACTS = 12;
export const MAX_FACT_CHARS = 180;
export const MAX_SUMMARY_FACT_CHARS = 240;

export interface CompileEvidence {
  docId: string;
  chunkId: number;
  content: string;
  headingPath?: string;
  contentHash?: string;
}

export interface FactEntry {
  text: string;
  source: CompileEvidence | null;
}

export interface ExtractedFacts {
  entries: FactEntry[];
  facts: string[];
  sources: Array<CompileEvidence | null>;
}

/** 证据引用格式：docId#chunkId[@contentHash16]；非法/缺失哈希时省略 @ 后缀。 */
export function formatEvidenceRef(
  evidence: Pick<CompileEvidence, "docId" | "chunkId" | "contentHash">,
): string {
  const base = `${evidence.docId}#${evidence.chunkId}`;
  const hash = evidence.contentHash;
  return hash && /^[a-f0-9]{16,}$/i.test(hash)
    ? `${base}@${hash.slice(0, 16).toLowerCase()}`
    : base;
}

/** 正文引用格式（展示/反查契约固定为 docId#chunkId，不携带哈希后缀）。 */
export function formatCitationRef(evidence: Pick<CompileEvidence, "docId" | "chunkId">): string {
  return `${evidence.docId}#${evidence.chunkId}`;
}

function hasSubstance(text: string): boolean {
  return text.replace(/[\p{P}\p{S}\s]/gu, "").length >= 2;
}

function cleanFact(text: string): string {
  return truncateSafe(sanitizeUntrusted(text.replace(/\s+/g, " ").trim()), MAX_FACT_CHARS, "…");
}

function splitLine(line: string): string[] {
  let cleaned = line.trim();
  if (!cleaned) return [];
  if (cleaned.startsWith("```")) return [];
  if (/^#{1,6}\s+/.test(cleaned)) return [];
  if (/^\|?[\s:|-]+\|?$/.test(cleaned)) return [];
  cleaned = cleaned.replace(/^(?:[-*+]|\d+[.)])\s+/, "").trim();
  if (!cleaned) return [];
  return cleaned
    .split(/(?<=[。！？!?；;])\s*/u)
    .map((part) => part.trim())
    .filter(hasSubstance);
}

function candidateFacts(content: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const line of content.replace(/\r\n?/g, "\n").split("\n")) {
    for (const sentence of splitLine(line)) {
      const fact = cleanFact(sentence);
      if (!fact || seen.has(fact)) continue;
      seen.add(fact);
      out.push(fact);
    }
  }
  if (out.length === 0) {
    const stripped = content
      .replace(/\r\n?/g, "\n")
      .split("\n")
      .filter((line) => !/^\s*#{1,6}\s+/.test(line) && !line.trim().startsWith("```"))
      .join(" ");
    const fallback = cleanFact(stripped);
    if (fallback && hasSubstance(fallback)) out.push(fallback);
  }
  return out;
}

/**
 * 确定性要点抽取：按轮转顺序从各片段取句（保证每个片段先贡献一条），总计 ≤12 条；
 * 每条要点携带来源对象，供 LLM 等长回填后仍按位恢复 `[kb:docId#chunkId]` 引用。
 */
export function extractEvidenceFacts(
  evidence: readonly CompileEvidence[],
  summary: string,
): ExtractedFacts {
  const buckets = evidence.map((item) =>
    candidateFacts(item.content).map((text) => ({ text, source: item as CompileEvidence | null })),
  );
  const entries: FactEntry[] = [];
  const seen = new Set<string>();
  let round = 0;
  let progressed = true;
  while (entries.length < MAX_COMPILE_FACTS && progressed && round < 64) {
    progressed = false;
    for (let i = 0; i < buckets.length && entries.length < MAX_COMPILE_FACTS; i += 1) {
      const candidate = buckets[i]?.[round];
      if (!candidate) continue;
      progressed = true;
      if (seen.has(candidate.text)) continue;
      seen.add(candidate.text);
      entries.push(candidate);
    }
    round += 1;
  }
  if (entries.length === 0 && summary.trim()) {
    const text = truncateSafe(
      sanitizeUntrusted(summary.replace(/\s+/g, " ").trim()),
      MAX_SUMMARY_FACT_CHARS,
      "…",
    );
    if (text) entries.push({ text, source: null });
  }
  return {
    entries,
    facts: entries.map((entry) => entry.text),
    sources: entries.map((entry) => entry.source),
  };
}

/** 从证据 headingPath 取最末级标题，作为缺省标题/摘要的确定性来源。 */
export function deriveHeadingTitle(evidence: readonly CompileEvidence[]): string | undefined {
  for (const item of evidence) {
    const parts = (item.headingPath ?? "")
      .split(">")
      .map((part) =>
        part
          .trim()
          .replace(/^H[1-6]\s+/i, "")
          .replace(/^#+\s*/, "")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .filter(Boolean);
    const leaf = parts[parts.length - 1];
    if (!leaf) continue;
    const title = truncateSafe(sanitizeUntrusted(leaf), 80, "…").trim();
    if (title) return title;
  }
  return undefined;
}
