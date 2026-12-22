/**
 * 从证据索引片段编译（纯编排 helper）：读取片段、缺失校验后委派 CompilerEngine.compile。
 * 职责：供 CompilerEngine.compileFromChunks 与工作台只读编译预览复用同一证据收集逻辑。
 * 边界：只读索引；不直接保存提案（是否落盘由 preview 标记决定）；不访问宿主/网络。
 * 失败模式：超过 12 片段/缺失片段抛 DomainError，不静默截断。
 * 质量属性：FR-13、FR-15、FR-58、REL-04。
 */
import { DomainError } from "../contracts/errors";
import type { CompileFromChunksInput, CompileInput, CompileResult } from "./compiler-types";
import type { CompileEvidence } from "./compiler-facts";

export interface CompileFromChunksHost {
  compile(input: CompileInput): Promise<CompileResult>;
}

/** 收集去重片段证据并调用 compile；preview=true 时透传只读预览标记。 */
export async function compileFromChunksWith(
  host: CompileFromChunksHost,
  input: CompileFromChunksInput,
): Promise<CompileResult> {
  if (input.chunkIds.length > 12) {
    throw new DomainError("AW_BAD_REQUEST", "chunkIds 单次最多 12 个", "减少证据片段或分多次编译");
  }
  const evidence: CompileEvidence[] = [];
  const ids = Array.from(new Set(input.chunkIds));
  const missing: number[] = [];
  for (const chunkId of ids) {
    const chunk = await input.wikiIndex.getChunk(input.docId, chunkId);
    if (chunk) {
      evidence.push({
        docId: input.docId,
        chunkId,
        content: chunk.content,
        headingPath: chunk.headingPath,
        contentHash: chunk.contentHash,
      });
    } else {
      missing.push(chunkId);
    }
  }
  if (missing.length > 0) {
    const preview = missing.slice(0, 5).join(", ");
    throw new DomainError(
      "AW_NOT_FOUND",
      `未找到指定证据片段：${preview}${missing.length > 5 ? ` 等 ${missing.length} 个` : ""}`,
      "先调用 awiki_search 确认 docId/chunkId 全部存在",
    );
  }
  return host.compile({
    ...(input.summary ? { summary: input.summary } : {}),
    ...(input.targetPageId ? { targetPageId: input.targetPageId } : {}),
    ...(input.title ? { title: input.title } : {}),
    ...(input.type ? { type: input.type } : {}),
    ...(input.aliases ? { aliases: input.aliases } : {}),
    ...(input.tags ? { tags: input.tags } : {}),
    ...(input.relatedPageIds ? { relatedPageIds: input.relatedPageIds } : {}),
    ...(input.useLlm ? { useLlm: true } : {}),
    ...(input.kbId ? { kbId: input.kbId } : {}),
    ...(input.appliesTo !== undefined ? { appliesTo: input.appliesTo } : {}),
    ...(input.validFrom !== undefined ? { validFrom: input.validFrom } : {}),
    ...(input.validUntil !== undefined ? { validUntil: input.validUntil } : {}),
    ...(input.supersededBy !== undefined ? { supersededBy: input.supersededBy } : {}),
    ...(input.replaceDocumentSources ? { allowReplaceSourcesOfDocId: input.docId } : {}),
    ...(input.preview ? { preview: true } : {}),
    evidence,
  });
}
