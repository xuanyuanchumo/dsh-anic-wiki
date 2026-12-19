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
  if (pos > 0 && pos < text.length) {
    const prev = text.charCodeAt(pos - 1);
    const next = text.charCodeAt(pos);
    if (prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) return pos - 1;
  }
  return pos;
}

export function makeSnippet(
  content: string,
  terms: string[],
  maxChars = MAX_SNIPPET_CHARS,
): SnippetResult {
  if (content.length === 0) return { text: "", relStart: 0, relEnd: 0 };
  if (content.length <= maxChars) return { text: content, relStart: 0, relEnd: content.length };
  const lower = content.toLowerCase();
  let firstHit = -1;
  for (const t of terms) {
    if (!t) continue;
    const idx = lower.indexOf(t);
    if (idx !== -1 && (firstHit === -1 || idx < firstHit)) firstHit = idx;
  }
  const center = firstHit === -1 ? 0 : firstHit;
  const budget = maxChars - 2;
  let start = Math.max(0, center - Math.floor(budget / 3));
  start = safeBoundary(content, start);
  if (start > 0 && start < content.length) {
    const slice = content.slice(start, start + 40);
    const sentence = /[。！？.!?\n]/.exec(slice);
    if (sentence && sentence.index >= 0 && sentence.index < 24)
      start = safeBoundary(content, start + sentence.index + 1);
  }
  let end = Math.min(content.length, start + budget);
  end = safeBoundary(content, end);
  if (end <= start) {
    start = 0;
    end = safeBoundary(content, budget);
  }
  const prefix = start > 0 ? "…" : "";
  const suffix = end < content.length ? "…" : "";
  return { text: `${prefix}${content.slice(start, end)}${suffix}`, relStart: start, relEnd: end };
}
