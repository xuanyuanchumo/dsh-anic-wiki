/**
 * 知识入库统一清洗管线（纯函数）：通用文档清洗与会话经验强清洗。
 * 职责：归一化换行/BOM/零宽字符/控制字符、压缩空行、去除相邻重复行；会话经验额外过滤寒暄/角色前缀、
 *       脱敏敏感信息、中立化 Markdown 标题与 wikilink，并以最小信息量质量门拒绝空泛经验。
 * 边界：不访问宿主/网络/文件；通用文档清洗不改写正文语义、链接与代码示例，不调用 LLM；
 *       隐私脱敏 `redact` 仅在会话经验与会话输入侧启用，避免误伤技术文档中的示例地址。
 * 失败模式：非字符串按空串处理；不抛异常。
 * 质量属性：FR-57、SEC-03、SEC-05、REL-04。
 */
import { redact } from "./redact";
import { sanitizeUntrusted, truncateSafe } from "./sanitize";

// eslint-disable-next-line no-control-regex -- 有意识别需要剔除的控制字符
const CONTROL_CHARS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
const ZERO_WIDTH_CHARS = /[\u200b-\u200d\u2060\ufeff\u180e]/g;
const FILLER_LINE =
  /^(?:好的|好|嗯|嗯嗯|哦|谢谢|多谢|感谢|收到|明白了?|知道了|没问题|可以|行|ok|okay|sure|thanks|thank you|got it)[\s,，.。!！~～…]*$/i;
const FILLER_PREFIX =
  /^(?:好的|嗯嗯?|哦|谢谢|多谢|感谢|收到|明白了?|没问题|当然|sure|okay|ok)[\s,，.。!！~～:：]+/i;
const ROLE_PREFIX = /^(?:system|assistant|user|tool)\s*:/i;
const HEADING_LINE = /^(\s*)(#{1,6})\s+/;
const MIN_EXPERIENCE_CHARS = 8;
const MIN_DEDUPE_LINE_CHARS = 8;

export interface CleanStats {
  beforeChars: number;
  afterChars: number;
  removedControlChars: number;
  collapsedBlankRuns: number;
  dedupedLines: number;
  redacted: boolean;
}

export interface CleanResult {
  text: string;
  changed: boolean;
  stats: CleanStats;
}

function emptyStats(beforeChars = 0): CleanStats {
  return {
    beforeChars,
    afterChars: 0,
    removedControlChars: 0,
    collapsedBlankRuns: 0,
    dedupedLines: 0,
    redacted: false,
  };
}

function countMatches(text: string, pattern: RegExp): number {
  const matches = text.match(pattern);
  return matches ? matches.length : 0;
}

/** 行级归一：行尾空白去除、连续空行折叠为最多 1 个空行（\n{3,}→\n\n）、相邻重复长行去重（不动缩进内容）。 */
function normalizeLines(text: string): {
  lines: string[];
  collapsedBlankRuns: number;
  dedupedLines: number;
} {
  const rawLines = text.split("\n");
  const out: string[] = [];
  let blankRun = 0;
  let collapsedBlankRuns = 0;
  let dedupedLines = 0;
  for (const raw of rawLines) {
    const line = raw.replace(/[ \t]+$/, "");
    if (line.trim() === "") {
      blankRun += 1;
      if (blankRun <= 1) out.push("");
      else collapsedBlankRuns += 1;
      continue;
    }
    blankRun = 0;
    const prev = out.length > 0 ? out[out.length - 1] : undefined;
    if (prev === line && line.trim().length >= MIN_DEDUPE_LINE_CHARS) {
      dedupedLines += 1;
      continue;
    }
    out.push(line);
  }
  while (out.length > 0 && out[0] === "") out.shift();
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return { lines: out, collapsedBlankRuns, dedupedLines };
}

/** 通用知识文档清洗（所有导入/编译输入的基线清洗，保持技术内容语义不变）。 */
export function cleanKnowledgeText(raw: string, options: { maxChars?: number } = {}): CleanResult {
  if (typeof raw !== "string") return { text: "", changed: false, stats: emptyStats() };
  const beforeChars = raw.length;
  let removedControlChars = 0;
  let text = raw.replace(/\r\n?/g, "\n");
  removedControlChars += countMatches(text, CONTROL_CHARS);
  text = text.replace(CONTROL_CHARS, "").replace(ZERO_WIDTH_CHARS, "");
  const { lines, collapsedBlankRuns, dedupedLines } = normalizeLines(text);
  let cleaned = lines.join("\n");
  if (options.maxChars && options.maxChars > 0)
    cleaned = truncateSafe(cleaned, options.maxChars, "…");
  const stats: CleanStats = {
    beforeChars,
    afterChars: cleaned.length,
    removedControlChars,
    collapsedBlankRuns,
    dedupedLines,
    redacted: false,
  };
  return { text: cleaned, changed: cleaned !== raw, stats };
}

/**
 * 会话经验强清洗：不可信边界净化 → 脱敏 → 过滤寒暄/角色前缀 → 中立化标题与 wikilink → 质量门。
 * 返回空串表示清洗后信息量不足，调用方应跳过该片段/候选，不得以原文兜底入库。
 */
export function cleanSessionExperienceText(
  raw: string,
  options: { maxChars?: number; minMeaningfulChars?: number; keepFiller?: boolean } = {},
): CleanResult & { filteredFiller: number } {
  if (typeof raw !== "string" || raw.trim() === "") {
    return {
      text: "",
      changed: typeof raw === "string" && raw !== "",
      stats: emptyStats(typeof raw === "string" ? raw.length : 0),
      filteredFiller: 0,
    };
  }
  const beforeChars = raw.length;
  const sanitized = sanitizeUntrusted(raw);
  const redactedText = redact(sanitized);
  const redacted = redactedText !== sanitized;
  let removedControlChars = 0;
  removedControlChars += countMatches(redactedText, CONTROL_CHARS);
  const base = redactedText.replace(CONTROL_CHARS, "").replace(ZERO_WIDTH_CHARS, "");
  const filterFiller = options.keepFiller !== true;
  let filteredFiller = 0;
  const kept: string[] = [];
  for (const rawLine of base.replace(/\r\n?/g, "\n").split("\n")) {
    let line = rawLine.replace(/[ \t]+/g, " ").trim();
    if (!line) {
      kept.push("");
      continue;
    }
    if (filterFiller && FILLER_LINE.test(line)) {
      filteredFiller += 1;
      continue;
    }
    const roleMatch = ROLE_PREFIX.exec(line);
    if (roleMatch) {
      filteredFiller += 1;
      line = line.slice(roleMatch[0].length).trim();
      if (!line || (filterFiller && FILLER_LINE.test(line))) continue;
    }
    const withoutPrefix = filterFiller ? line.replace(FILLER_PREFIX, "") : line;
    if (withoutPrefix !== line) {
      filteredFiller += 1;
      line = withoutPrefix.trim();
      if (!line || FILLER_LINE.test(line)) continue;
    }
    line = line
      .replace(
        HEADING_LINE,
        (_m, space: string, hashes: string) => `${space}${hashes.replaceAll("#", "＃")} `,
      )
      .replace(/\[\[/g, "[ [")
      .replace(/\]\]/g, "] ]");
    kept.push(line);
  }
  const normalized = normalizeLines(kept.join("\n"));
  let cleaned = normalized.lines.join("\n");
  if (options.maxChars && options.maxChars > 0)
    cleaned = truncateSafe(cleaned, options.maxChars, "…");
  const minMeaningful = options.minMeaningfulChars ?? MIN_EXPERIENCE_CHARS;
  if (minMeaningful > 0 && meaningfulLength(cleaned) < minMeaningful) cleaned = "";
  const stats: CleanStats = {
    beforeChars,
    afterChars: cleaned.length,
    removedControlChars,
    collapsedBlankRuns: normalized.collapsedBlankRuns,
    dedupedLines: normalized.dedupedLines,
    redacted,
  };
  return { text: cleaned, changed: cleaned !== raw, stats, filteredFiller };
}

/** 有效信息长度：剔除空白、标点与常见填充语气词后的字符数（CJK/字母/数字）。 */
export function meaningfulLength(text: string): number {
  return (text.match(/[\p{L}\p{N}]/gu) ?? []).length;
}

/** 会话经验是否通过最小质量门（清洗后仍有足够有效信息）。 */
export function isUsableExperienceText(text: string): boolean {
  return typeof text === "string" && meaningfulLength(text) >= MIN_EXPERIENCE_CHARS;
}
