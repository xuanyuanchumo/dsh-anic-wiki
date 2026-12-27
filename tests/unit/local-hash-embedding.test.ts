/**
 * 本地哈希向量嵌入单测：确定性、L2 归一化、维度边界、CJK/ASCII 特征抽取与相似度排序。
 */
import { describe, expect, it } from "vite-plus/test";
import { cosineSimilarity } from "../../src/adapters/embedding-lane";
import {
  createLocalHashEmbedder,
  extractEmbedFeatures,
  fnv1a32,
  localHashEmbed,
  LOCAL_HASH_EMBED_DIM,
  normalizeEmbedText,
} from "../../src/adapters/local-hash-embedding";

describe("local-hash embedding", () => {
  it("is deterministic, finite and L2-normalized with fixed dimensions", () => {
    const text = "证据检索与编译 Wiki：evidence retrieval pipeline v2";
    const vector = localHashEmbed(text);
    expect(vector).not.toBeNull();
    expect(vector).toHaveLength(LOCAL_HASH_EMBED_DIM);
    let norm = 0;
    for (const value of vector ?? []) {
      expect(Number.isFinite(value)).toBe(true);
      norm += value * value;
    }
    expect(Math.sqrt(norm)).toBeCloseTo(1, 10);
    expect(localHashEmbed(text)).toEqual(vector);
    expect(localHashEmbed("证据检索与编译 Wiki：evidence retrieval pipeline v2")).toEqual(vector);
    expect(localHashEmbed("证据检索与编译 Wiki：evidence retrieval pipeline v3")).not.toEqual(
      vector,
    );
    // 自定义维度仍归一化；非法维度/空文本/纯标点返回 null。
    const small = localHashEmbed("hello 证据", 32);
    expect(small).toHaveLength(32);
    expect(localHashEmbed("hello", 2)).toBeNull();
    expect(localHashEmbed("hello", Number.NaN)).toBeNull();
    expect(localHashEmbed("   \t\n")).toBeNull();
    expect(localHashEmbed("!!! ??? ---")).toBeNull();
  });

  it("ranks overlapping CJK and ASCII text above unrelated text", async () => {
    const query = localHashEmbed("证据检索 召回预算 evidence recall") ?? [];
    const near =
      localHashEmbed("证据检索与召回：按 token 预算装配 evidence recall 的查询结果") ?? [];
    const far = localHashEmbed("今天天气晴朗，适合去公园散步 and sunny weather tomorrow") ?? [];
    const nearScore = cosineSimilarity(query, near);
    const farScore = cosineSimilarity(query, far);
    expect(nearScore).toBeGreaterThan(0.3);
    expect(nearScore).toBeGreaterThan(farScore + 0.1);
    const embed = createLocalHashEmbedder();
    await expect(embed("证据检索")).resolves.toEqual(localHashEmbed("证据检索"));
    const fallback = createLocalHashEmbedder(Number.NaN);
    await expect(fallback("证据检索")).resolves.toHaveLength(LOCAL_HASH_EMBED_DIM);
  });

  it("normalizes text and extracts word/CJK unigram+bigram features and FNV-1a hashes", () => {
    expect(normalizeEmbedText("  ＡＢＣ\t\n 测 试  ")).toBe("abc 测 试");
    const features = extractEmbedFeatures("AB 证据");
    expect(features.get("w:ab")).toBe(1);
    expect(features.get("u:证")).toBe(0.5);
    expect(features.get("b:证据")).toBe(1);
    expect(features.has("w:a")).toBe(false);
    expect(fnv1a32("anic-wiki")).toBe(fnv1a32("anic-wiki"));
    expect(fnv1a32("anic-wiki")).not.toBe(fnv1a32("anic-wikj"));
  });
});
