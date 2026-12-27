/**
 * 本地确定性哈希向量嵌入（offline hashing vectorizer）：真实可用的 embedding 函数，无网络/无模型/无依赖。
 * 职责：把文本映射为 L2 归一化的定长向量，供 `EmbeddingVectorLane` 计算余弦相似度与持久化向量缓存。
 * 算法：NFKC+小写+空白折叠；ASCII 词元（≥2 字符）与 CJK 宽字符（单字权重 0.5、相邻二元组权重 1.0）作特征；
 *   sublinear tf（1+ln tf）→ FNV-1a 32 位哈希到 `dims` 桶并按高位符号累加（signed hashing trick）→ L2 归一化。
 * 边界：纯函数、确定性（同文本同向量）；空文本/无特征返回 null；非字符串/非法维度返回 null；不保存原文。
 * 质量属性：FR-02、FR-46、REL-05、SEC-02（无网络/凭据面）。
 */
export const LOCAL_HASH_EMBED_DIM = 256;
export const LOCAL_HASH_EMBED_MODEL = "local-hash-v1-256";

const FNV_OFFSET = 0x811c9dc5;
const FNV_PRIME = 0x01000193;
const WORD_RE = /[a-z0-9_]{2,}/g;
const WIDE_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const MIN_DIMS = 8;
const MAX_DIMS = 4096;

/** FNV-1a 32 位散列（无符号）。 */
export function fnv1a32(text: string): number {
  let hash = FNV_OFFSET;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME) >>> 0;
  }
  return hash >>> 0;
}

/** 文本归一化（仅用于特征抽取，不落盘）。 */
export function normalizeEmbedText(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** 归一化文本 → 特征加权计数；导出供单测与规格核对。 */
export function extractEmbedFeatures(text: string): Map<string, number> {
  const counts = new Map<string, number>();
  const add = (feature: string, weight: number): void => {
    counts.set(feature, (counts.get(feature) ?? 0) + weight);
  };
  const normalized = normalizeEmbedText(text);
  for (const match of normalized.matchAll(WORD_RE)) add(`w:${match[0]}`, 1);
  let run: string[] = [];
  const flushRun = (): void => {
    for (let i = 0; i < run.length; i += 1) {
      add(`u:${run[i]}`, 0.5);
      if (i > 0) add(`b:${run[i - 1]}${run[i]}`, 1);
    }
    run = [];
  };
  for (const ch of normalized) {
    if (WIDE_RE.test(ch)) run.push(ch);
    else flushRun();
  }
  flushRun();
  return counts;
}

function normalizeDims(dims: number): number | null {
  if (!Number.isFinite(dims)) return null;
  const n = Math.floor(dims);
  if (n < MIN_DIMS || n > MAX_DIMS) return null;
  return n;
}

/**
 * 本地哈希嵌入：返回 L2 归一化的 `dims` 维向量；无可用特征或非法输入返回 null。
 */
export function localHashEmbed(text: string, dims: number = LOCAL_HASH_EMBED_DIM): number[] | null {
  if (typeof text !== "string") return null;
  const size = normalizeDims(dims);
  if (size === null) return null;
  const features = extractEmbedFeatures(text);
  if (features.size === 0) return null;
  const vector = Array.from({ length: size }, () => 0);
  for (const [feature, tf] of features) {
    const hash = fnv1a32(feature);
    const bucket = hash % size;
    const sign = ((hash >>> 31) & 1) === 0 ? 1 : -1;
    vector[bucket] = (vector[bucket] ?? 0) + sign * (1 + Math.log(tf));
  }
  let norm = 0;
  for (const v of vector) norm += v * v;
  if (!(norm > 0) || !Number.isFinite(norm)) return null;
  const inv = 1 / Math.sqrt(norm);
  return vector.map((v) => v * inv);
}

/** 构造可注入 `EmbeddingVectorLane` 的异步嵌入函数。 */
export function createLocalHashEmbedder(
  dims: number = LOCAL_HASH_EMBED_DIM,
): (text: string) => Promise<number[] | null> {
  const size = normalizeDims(dims) ?? LOCAL_HASH_EMBED_DIM;
  return async (text: string) => localHashEmbed(text, size);
}
