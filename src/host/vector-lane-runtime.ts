/**
 * 内置向量 lane 装配：本地哈希 embedding + 证据索引分块源 → EmbeddingVectorLane（可挂持久化向量缓存）。
 * 边界：无网络/模型/密钥；索引尚未打开或读取失败时 listChunks 返回空，不阻断词法召回；
 *   不直接写库，仅经注入的 VectorCachePort（derived/vectors.sqlite）缓存向量。
 * 质量属性：FR-02、FR-46、REL-05、MNT-01。
 */
import type { LexicalIndex, VectorLane } from "../contracts/ports";
import {
  EmbeddingVectorLane,
  type EmbeddingChunk,
  type EmbeddingChunkSource,
} from "../adapters/embedding-lane";
import { createLocalHashEmbedder, LOCAL_HASH_EMBED_MODEL } from "../adapters/local-hash-embedding";

/** 单次向量检索最多参与嵌入/打分的前 N 个片段（与 EmbeddingVectorLane 默认一致，集中声明）。 */
export const VECTOR_LANE_MAX_CHUNKS = 5000;
/**
 * 内置本地哈希向量 lane 的相似度噪声门限：哈希碰撞会产生接近 0 的余弦分，
 * 若进入 RRF 融合会拿到基础名次分而挤占词法命中，故低于门限的片段不返回。
 */
export const LOCAL_HASH_MIN_SCORE = 0.05;

export interface IndexChunkSourceOptions {
  /** 延迟取索引（运行期先装配向量 lane、后打开索引，避免循环依赖）。 */
  getIndex: () => LexicalIndex | undefined;
  maxChunks?: number;
}

/** 证据索引 → 向量 lane 分块源：按文档枚举片段，按出现顺序截断到上限。 */
export function createIndexChunkSource(options: IndexChunkSourceOptions): EmbeddingChunkSource {
  const maxChunks = Math.max(0, Math.floor(options.maxChunks ?? VECTOR_LANE_MAX_CHUNKS));
  return {
    async listChunks(): Promise<EmbeddingChunk[]> {
      const index = options.getIndex();
      if (!index || maxChunks === 0) return [];
      const out: EmbeddingChunk[] = [];
      try {
        const docs = await index.listDocuments();
        for (const doc of docs) {
          if (out.length >= maxChunks) break;
          const chunks = await index.listChunks(doc.docId);
          for (const chunk of chunks) {
            if (out.length >= maxChunks) break;
            out.push({ docId: doc.docId, chunkId: chunk.chunkId, content: chunk.content });
          }
        }
      } catch {
        return out;
      }
      return out;
    },
  };
}

export interface LocalHashVectorLaneOptions {
  getIndex: () => LexicalIndex | undefined;
  now?: () => Date;
  maxChunks?: number;
  maxCacheEntries?: number;
  minScore?: number;
}

/** 构造内置本地哈希向量 lane（modelKey 固定，切换模型/维度时旧缓存自然失效；默认带噪声门限）。 */
export function createLocalHashVectorLane(
  options: LocalHashVectorLaneOptions,
): EmbeddingVectorLane {
  const maxChunks = Math.max(0, Math.floor(options.maxChunks ?? VECTOR_LANE_MAX_CHUNKS));
  return new EmbeddingVectorLane({
    embed: createLocalHashEmbedder(),
    source: createIndexChunkSource({
      getIndex: options.getIndex,
      ...(options.maxChunks !== undefined ? { maxChunks } : {}),
    }),
    modelKey: LOCAL_HASH_EMBED_MODEL,
    maxChunks,
    ...(options.maxCacheEntries !== undefined ? { maxCacheEntries: options.maxCacheEntries } : {}),
    minScore: options.minScore ?? LOCAL_HASH_MIN_SCORE,
    ...(options.now ? { now: options.now } : {}),
  });
}

export interface VectorLaneSlot {
  readonly lane: VectorLane;
  /** 绑定证据索引（openEvidenceIndex 成功后调用；内置 lane 的分块源据此枚举片段）。 */
  bind(index: LexicalIndex | undefined): void;
}

/** 选择向量 lane：调用方注入优先（宿主 embedding 端口/测试），否则用内置本地哈希 embedding lane。 */
export function createVectorLaneSlot(
  injected: VectorLane | undefined,
  now: () => Date,
): VectorLaneSlot {
  if (injected) return { lane: injected, bind: () => undefined };
  let indexRef: LexicalIndex | undefined;
  const lane = createLocalHashVectorLane({ getIndex: () => indexRef, now });
  return {
    lane,
    bind: (index) => {
      indexRef = index;
    },
  };
}
