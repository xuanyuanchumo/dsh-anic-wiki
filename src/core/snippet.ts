/**
 * 检索片段窗口（≤400 字符）。
 * 职责：在命中词附近取窗口，优先句子边界，返回原块内相对偏移。
 * 边界：纯函数；不返回整块正文；偏移为 UTF-16 码元下标。
 * 质量属性：UP-01、PERF-03、SEC-03。
 */
import { MAX_SNIPPET_CHARS } from "../contracts/constants";

export interface SnippetResult {
  text: string;
  relStart: number;
  relEnd: number;
}

function safeBoundary(text: string, pos: number): number {
  const clamped = Math.max(0, Math.min(text.length, pos));
  if (clamped > 0 && clamped < text.length) {
    const prev = text.charCodeAt(clamped - 1);
    const next = text.charCodeAt(clamped);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) return clamped - 1;
  }
  return clamped;
}

/** 向后对齐到码点边界（用于起点）：落在代理对中间时前进到下一个码元。 */
function ceilBoundary(text: string, pos: number): number {
  const clamped = Math.max(0, Math.min(text.length, pos));
  if (clamped > 0 && clamped < text.length) {
    const prev = text.charCodeAt(clamped - 1);
    const next = text.charCodeAt(clamped);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) return clamped + 1;
  }
  return clamped;
}

interface FoldedText {
  lower: string;
  origin: number[];
}

/**
 * 小写折叠并记录每个折叠码元对应的原始 UTF-16 起始下标。
 * 某些字符（如 U+0130 `İ`）小写后会展开为多个码元，直接对 `toLowerCase()` 结果取下标
 * 会把片段偏移错位到原文错误位置。
 */
function foldWithMap(text: string): FoldedText {
  let lower = "";
  const origin: number[] = [];
  for (let i = 0; i < text.length;) {
    const cp = text.codePointAt(i) ?? 0;
    const width = cp > 0xffff ? 2 : 1;
    const folded = text.slice(i, i + width).toLowerCase();
    lower += folded;
    for (let k = 0; k < folded.length; k += 1) origin.push(i);
    i += width;
  }
  return { lower, origin };
}

function charWidthAt(text: string, index: number): number {
  return (text.codePointAt(index) ?? 0) > 0xffff ? 2 : 1;
}

interface TermHit {
  start: number;
  end: number;
}

function findEarliestHit(content: string, terms: string[]): TermHit | undefined {
  if (!Array.isArray(terms) || terms.length === 0) return undefined;
  const usable = terms.filter((t) => typeof t === "string" && t.length > 0);
  if (usable.length === 0) return undefined;
  const { lower, origin } = foldWithMap(content);
  let best: TermHit | undefined;
  for (const term of usable) {
    const needle = term.toLowerCase();
    if (!needle) continue;
    const idx = lower.indexOf(needle);
    if (idx < 0) continue;
    const start = origin[idx];
    const last = origin[idx + needle.length - 1];
    if (start === undefined || last === undefined) continue;
    const end = last + charWidthAt(content, last);
    if (!best || start < best.start) best = { start, end };
  }
  return best;
}

export function makeSnippet(
  content: string,
  terms: string[],
  maxChars = MAX_SNIPPET_CHARS,
): SnippetResult {
  const empty: SnippetResult = { text: "", relStart: 0, relEnd: 0 };
  if (typeof content !== "string" || content.length === 0) return empty;
  if (typeof maxChars !== "number" || !Number.isFinite(maxChars)) return empty;
  const limit = Math.floor(maxChars);
  if (limit <= 0) return empty;
  if (content.length <= limit) return { text: content, relStart: 0, relEnd: content.length };
  // 预算小到无法同时容纳正文与省略号时只返回省略标记，避免超限或切出半个代理对。
  if (limit < 3) return { text: "…", relStart: 0, relEnd: 0 };
  const hit = findEarliestHit(content, terms);
  // 始终为前后省略号各预留 1 个码元，正文窗口长度不超过 budget，总长必 ≤ limit。
  const budget = limit - 2;
  const hitLength = hit ? hit.end - hit.start : 0;
  let start: number;
  let end: number;
  if (hit && hitLength <= budget) {
    // 命中词完整落在预算内：围绕命中词取窗口，块尾不足时整体左移，
    // 起点用 ceilBoundary（只会缩窗）、终点用 safeBoundary（不拆代理对）。
    let desired = Math.max(0, hit.start - Math.floor((budget - hitLength) / 2));
    if (desired + budget > content.length) desired = Math.max(0, content.length - budget);
    start = ceilBoundary(content, desired);
    if (start > hit.start) start = hit.start;
    end = safeBoundary(content, Math.min(content.length, start + budget));
    if (end < hit.end) {
      end = hit.end;
      start = Math.max(0, Math.min(hit.start, end - budget));
      start = ceilBoundary(content, start);
      end = safeBoundary(content, Math.min(content.length, start + budget));
    }
  } else {
    // 无命中或命中词本身超出预算：从头取安全前缀窗口。
    start = 0;
    end = safeBoundary(content, Math.min(content.length, budget));
  }
  // 句界优先：仅当前进后的起点仍不越过命中词起点时才采用，避免把命中词甩出窗口。
  if (start > 0 && start < content.length) {
    const slice = content.slice(start, start + 40);
    const sentence = /[。！？.!?\n]/.exec(slice);
    if (sentence && sentence.index >= 0 && sentence.index < 24) {
      const next = ceilBoundary(content, start + sentence.index + 1);
      if ((!hit || next <= hit.start) && next < end) {
        start = next;
        end = safeBoundary(content, Math.min(content.length, start + budget));
        if (hit && end < hit.end) {
          start = hit.start;
          end = safeBoundary(content, Math.min(content.length, start + budget));
        }
      }
    }
  }
  const prefix = start > 0 ? "…" : "";
  const suffix = end < content.length ? "…" : "";
  return { text: `${prefix}${content.slice(start, end)}${suffix}`, relStart: start, relEnd: end };
}
