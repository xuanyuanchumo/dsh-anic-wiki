/**
 * Wiki wikilink 图与 2 跳衰减扩散（数学模型 §6.2）。
 * 职责：提取 [[pageId]]、构建行随机邻接、确定性扩散与归一化。
 * 边界：纯函数；不缓存；不访问存储。
 * 失败模式：未知/悬空节点不传播；空种子返回空数组。
 * 质量属性：UP-04、EXT-01、REL-04。
 */
import { GRAPH_ALPHA, GRAPH_DEPTH } from "../contracts/constants";

export interface GraphPage {
  pageId: string;
  body: string;
}

const WIKILINK = /\[\[([a-z0-9][a-z0-9-_]{0,63})(?:\|[^\]]+)?\]\]/g;

export function extractWikilinks(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(WIKILINK)) {
    if (m[1]) out.add(m[1]);
  }
  return Array.from(out).sort();
}

export function buildAdjacency(pages: GraphPage[]): Map<string, string[]> {
  const ids = new Set(pages.map((p) => p.pageId));
  const adj = new Map<string, string[]>();
  for (const p of pages) {
    adj.set(
      p.pageId,
      extractWikilinks(p.body).filter((t) => ids.has(t) && t !== p.pageId),
    );
  }
  return adj;
}

/** u = Σ_{d=0..depth} α^d (Tᵀ)^d u0；返回归一化 g=u/(1+u) 的降序列表。 */
export function graphDiffusion(
  seeds: Map<string, number>,
  adjacency: Map<string, string[]>,
  options: { alpha?: number; depth?: number } = {},
): Array<{ id: string; score: number }> {
  const alpha = options.alpha ?? GRAPH_ALPHA;
  const depth = options.depth ?? GRAPH_DEPTH;
  const acc = new Map<string, number>();
  const add = (id: string, value: number): void => {
    if (value === 0) return;
    acc.set(id, (acc.get(id) ?? 0) + value);
  };
  let layer = new Map<string, number>();
  for (const id of Array.from(seeds.keys()).sort()) {
    const v = seeds.get(id) ?? 0;
    if (v > 0) {
      layer.set(id, v);
      add(id, v);
    }
  }
  for (let d = 1; d <= depth; d += 1) {
    const next = new Map<string, number>();
    for (const src of Array.from(layer.keys()).sort()) {
      const targets = adjacency.get(src);
      if (!targets || targets.length === 0) continue;
      // (Tᵀ)^d 每跳只新增一次 α；不能对已含 α^(d-1) 的层再乘 α^d。
      const share = ((layer.get(src) ?? 0) * alpha) / targets.length;
      for (const t of [...targets].sort()) next.set(t, (next.get(t) ?? 0) + share);
    }
    for (const [id, v] of next) add(id, v);
    layer = next;
  }
  return Array.from(acc.entries())
    .map(([id, u]) => ({ id, score: Math.round((u / (1 + u)) * 1e6) / 1e6 }))
    .sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
