/**
 * 可选向量 lane：由调用方注入 embedding 函数与片段源（无内置模型/密钥/网络）。
 * 职责：embedding 余弦相似度排序，带片段向量缓存与错误隔离。
 * 边界：不可用/异常返回空列表，不阻断词法召回；调用方需显式选择启用。
 * 质量属性：FR-02、EXT-03、REL-05。
 */
import type { VectorLane } from "../contracts/ports";
import { sha256Hex } from "../core/hash";
import type { VectorCachePort } from "./vector-cache-sqlite";

export type EmbedText = (text: string) => Promise<number[] | null | undefined>;

export interface EmbeddingChunk {
  docId: string;
  chunkId: number;
  content: string;
}

export interface EmbeddingChunkSource {
  listChunks(): Promise<EmbeddingChunk[]>;
}

export interface EmbeddingVectorLaneOptions {
  embed: EmbedText;
  source: EmbeddingChunkSource;
  maxChunks?: number;
  maxCacheEntries?: number;
  minScore?: number;
  /** 可选 modelKey（provider/model/dimensions 等摘要）；缺省 default，用于持久化缓存隔离。 */
  modelKey?: string;
  /** 可选持久化缓存（derived/vectors.sqlite）；缺省仅内存缓存。 */
  persist?: VectorCachePort;
  now?: () => Date;
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return 0;
    dot += x * y;
    na += x * x;
    nb += y * y;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / Math.sqrt(na * nb);
}

function validVector(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((x) => typeof x === "number" && Number.isFinite(x))
  );
}

export class EmbeddingVectorLane implements VectorLane {
  readonly kind = "embedding" as const;
  private readonly cache = new Map<string, number[]>();
  private readonly maxChunks: number;
  private readonly maxCacheEntries: number;
  private readonly minScore: number;
  private modelKey: string;
  private persist: VectorCachePort | undefined;
  private readonly now: () => Date;

  constructor(private readonly options: EmbeddingVectorLaneOptions) {
    this.maxChunks = options.maxChunks ?? 5000;
    this.maxCacheEntries = Math.max(1, Math.floor(options.maxCacheEntries ?? 5000));
    this.minScore = options.minScore ?? 0;
    this.modelKey = options.modelKey ?? "default";
    this.persist = options.persist;
    this.now = options.now ?? (() => new Date());
  }

  /** 运行期挂载/替换持久化缓存（例如 derived/vectors.sqlite 打开成功后）。 */
  attachPersistence(persist: VectorCachePort, modelKey = this.modelKey): void {
    this.persist = persist;
    if (modelKey && modelKey !== this.modelKey) {
      this.cache.clear();
      this.modelKey = modelKey;
    }
  }

  invalidate(): void {
    this.cache.clear();
  }

  private async embedSafe(text: string): Promise<number[] | undefined> {
    try {
      const vector = await this.options.embed(text);
      return validVector(vector) ? vector : undefined;
    } catch {
      return undefined;
    }
  }

  async search(
    query: string,
    topK: number,
  ): Promise<Array<{ docId: string; chunkId: number; score: number }>> {
    const limit = Math.max(0, Math.floor(topK));
    if (limit === 0 || typeof query !== "string" || query.trim() === "") return [];
    const queryVector = await this.embedSafe(query);
    if (!queryVector) return [];
    let chunks: EmbeddingChunk[];
    try {
      chunks = await this.options.source.listChunks();
    } catch {
      return [];
    }
    const hits: Array<{ docId: string; chunkId: number; score: number }> = [];
    for (const chunk of chunks.slice(0, this.maxChunks)) {
      const chunkHash = sha256Hex(chunk.content);
      const key = `${chunk.docId}#${chunk.chunkId}#${chunkHash}`;
      let vector = this.cache.get(key);
      if (vector) {
        this.cache.delete(key);
        this.cache.set(key, vector);
      } else {
        const cached = await this.persist?.get(this.modelKey, chunkHash).catch(() => undefined);
        if (cached && cached.length === queryVector.length && validVector(cached)) {
          vector = cached;
        } else {
          vector = await this.embedSafe(chunk.content);
          if (!vector) continue;
          await this.persist
            ?.put(this.modelKey, chunkHash, vector, this.now().toISOString())
            .catch(() => undefined);
        }
        while (this.cache.size >= this.maxCacheEntries) {
          const oldest = this.cache.keys().next().value;
          if (typeof oldest !== "string") break;
          this.cache.delete(oldest);
        }
        this.cache.set(key, vector);
      }
      const score = cosineSimilarity(queryVector, vector);
      if (score >= this.minScore) {
        hits.push({ docId: chunk.docId, chunkId: chunk.chunkId, score });
      }
    }
    hits.sort(
      (a, b) => b.score - a.score || a.docId.localeCompare(b.docId) || a.chunkId - b.chunkId,
    );
    return hits.slice(0, limit);
  }
}

export function createEmbeddingVectorLane(
  options: EmbeddingVectorLaneOptions,
): EmbeddingVectorLane {
  return new EmbeddingVectorLane(options);
}
