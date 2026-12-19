/**
 * 确定性结构感知切块（数学模型 §3）。
 * 职责：按 ATX 标题/段落/句界切分，输出精确 UTF-16 偏移与 sha256。
 * 边界：纯函数；不读写文件；不修改空白语义。
 * 失败模式：空/纯空白返回 []；超长单句按 maxChars 硬切且不拆代理对。
 * 质量属性：UP-01、REL-04、PERF-01。
 */
import { CHUNK_MAX_CHARS, CHUNK_MIN_CHARS } from "../contracts/constants";
import { sha256Hex } from "./hash";

export interface ChunkDraft {
  ordinal: number;
  headingPath: string;
  content: string;
  contentHash: string;
  start: number;
  end: number;
}

interface Range {
  start: number;
  end: number;
}

interface Section extends Range {
  headingPath: string;
}

function isWhitespaceCode(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12 || code === 11;
}

/** 收缩到非空白范围；返回 null 表示纯空白。 */
export function trimRange(source: string, start: number, end: number): Range | null {
  let s = start;
  let e = end;
  while (s < e && isWhitespaceCode(source.charCodeAt(s))) s += 1;
  while (e > s && isWhitespaceCode(source.charCodeAt(e - 1))) e -= 1;
  return s < e ? { start: s, end: e } : null;
}

function safeCut(source: string, start: number, limit: number, end: number): number {
  let cut = Math.min(start + limit, end);
  if (cut > start + 1 && cut < end) {
    const prev = source.charCodeAt(cut - 1);
    const next = source.charCodeAt(cut);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) cut -= 1;
  }
  return Math.max(start + 1, cut);
}

function sentenceBoundary(source: string, start: number, end: number): number {
  const punct = "。！？.!?；;\n";
  for (let i = start; i < end; i += 1) {
    if (punct.includes(source[i] ?? "")) return i + 1;
  }
  return end;
}

/** 把超长段落切成 ≤max 的片段。 */
function splitLongParagraph(source: string, range: Range, max: number): Range[] {
  const out: Range[] = [];
  let cursor = range.start;
  while (cursor < range.end) {
    const candidate = trimRange(source, cursor, range.end);
    if (!candidate) break;
    const remaining = candidate.end - candidate.start;
    let cut: number;
    if (remaining <= max) cut = candidate.end;
    else {
      const b = sentenceBoundary(source, candidate.start + 1, candidate.end);
      cut =
        b - candidate.start <= max && b > candidate.start
          ? b
          : safeCut(source, candidate.start, max, candidate.end);
    }
    const piece = trimRange(source, candidate.start, cut);
    if (piece) out.push(piece);
    cursor = cut;
  }
  return out;
}

function toSections(source: string): Section[] {
  const sections: Section[] = [];
  const stack: Array<{ level: number; title: string }> = [];
  let fence: string | null = null;
  let sectionStart = 0;
  let headingPath = "";
  let pos = 0;
  while (pos <= source.length) {
    const nl = source.indexOf("\n", pos);
    const lineEnd = nl === -1 ? source.length : nl;
    const line = source.slice(pos, lineEnd).replace(/\r$/, "");
    const fenceMatch = /^\s*(```+|~~~+)/.exec(line);
    let headingLevel = 0;
    let headingTitle = "";
    if (fenceMatch) {
      const marker = fenceMatch[1]!.slice(0, 3);
      fence = fence === null ? marker : fence === marker ? null : fence;
    } else if (fence === null) {
      const m = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
      if (m) {
        headingLevel = m[1]!.length;
        headingTitle = m[2]!.trim();
      }
    }
    if (headingLevel > 0) {
      const prev = trimRange(source, sectionStart, pos);
      if (prev) sections.push({ ...prev, headingPath });
      while (stack.length > 0 && (stack[stack.length - 1]?.level ?? 0) >= headingLevel) stack.pop();
      stack.push({ level: headingLevel, title: headingTitle });
      headingPath = stack.map((h) => `H${h.level} ${h.title}`).join(" > ");
      sectionStart = pos;
    }
    if (nl === -1) break;
    pos = nl + 1;
  }
  const tail = trimRange(source, sectionStart, source.length);
  if (tail) sections.push({ ...tail, headingPath });
  return sections;
}

function paragraphsOf(source: string, range: Section): Range[] {
  const paras: Range[] = [];
  let cursor = range.start;
  while (cursor < range.end) {
    const nl = source.indexOf("\n", cursor);
    const lineEnd = nl === -1 || nl >= range.end ? range.end : nl;
    const raw = source.slice(cursor, lineEnd).replace(/\r$/, "");
    if (raw.trim() === "") {
      cursor = lineEnd + 1;
      continue;
    }
    const start = cursor;
    let end = lineEnd;
    let p = lineEnd + 1;
    while (p < range.end) {
      const n = source.indexOf("\n", p);
      const le = n === -1 || n >= range.end ? range.end : n;
      const line = source.slice(p, le).replace(/\r$/, "");
      if (line.trim() === "") break;
      end = le;
      p = le + 1;
    }
    const trimmed = trimRange(source, start, end);
    if (trimmed) paras.push(trimmed);
    cursor = p;
  }
  return paras;
}

/** 主入口：将源文本切为确定性块序列。 */
export function splitDocument(
  source: string,
  options: { max?: number; min?: number } = {},
): ChunkDraft[] {
  const max = Math.max(1, options.max ?? CHUNK_MAX_CHARS);
  const min = Math.max(0, Math.min(options.min ?? CHUNK_MIN_CHARS, max));
  if (!source || source.trim() === "") return [];
  const blocks: Array<Range & { headingPath: string }> = [];
  for (const section of toSections(source)) {
    const paras = paragraphsOf(source, section);
    let pending: (Range & { headingPath: string }) | null = null;
    const flush = (): void => {
      if (pending) blocks.push(pending);
      pending = null;
    };
    for (const para of paras) {
      const pieces = para.end - para.start <= max ? [para] : splitLongParagraph(source, para, max);
      for (const piece of pieces) {
        if (pending && piece.end - pending.start > max) flush();
        if (pending) pending.end = piece.end;
        else pending = { start: piece.start, end: piece.end, headingPath: section.headingPath };
      }
    }
    flush();
  }
  const merged: typeof blocks = [];
  for (const block of blocks) {
    const last = merged[merged.length - 1];
    if (
      last &&
      last.headingPath === block.headingPath &&
      (last.end - last.start < min || block.end - block.start < min) &&
      block.end - last.start <= max
    ) {
      last.end = block.end;
    } else merged.push({ ...block });
  }
  return merged.map((b, ordinal) => {
    const content = source.slice(b.start, b.end);
    return {
      ordinal,
      headingPath: b.headingPath,
      content,
      contentHash: sha256Hex(content),
      start: b.start,
      end: b.end,
    };
  });
}
