/**
 * 知识库只读用例共享上下文（v0.14.0 从 console-kb 拆分）：依赖形状与知识库描述符解析。
 */
import type { AnicWikiConfig } from "../contracts/config";
import type { LexicalIndex } from "../contracts/ports";
import { normalizeKnowledgeBaseId, type KnowledgeBaseDescriptor } from "../shared/knowledge-bases";
import { ConsoleError } from "./console-error";
import type { WikiStoreLike } from "./status-types";

export interface ConsoleKbDeps {
  config: AnicWikiConfig;
  descriptors: () => readonly KnowledgeBaseDescriptor[];
  index: Pick<LexicalIndex, "listDocuments"> &
    Partial<Pick<LexicalIndex, "getDocument" | "listChunks" | "getChunk">>;
  wiki: WikiStoreLike;
  degraded: () => string[];
  /** 可选时钟（ISO 字符串，质量诊断用）；缺省使用当前时间。 */
  now?: () => string;
  /** 知识流转汇总：当前知识库提案计数（pending/total）；缺失时 flow 中提案计数为 0。 */
  proposalStats?: (kbId: string) => Promise<{ pending: number; total: number }>;
}

export function resolveDescriptor(deps: ConsoleKbDeps, kbIdRaw: unknown): KnowledgeBaseDescriptor {
  let descriptors: readonly KnowledgeBaseDescriptor[] = [];
  try {
    descriptors = deps.descriptors();
  } catch {
    /* 回退未知知识库 */
  }
  const kbId = normalizeKnowledgeBaseId(kbIdRaw);
  const descriptor = kbId ? descriptors.find((kb) => kb.id === kbId) : undefined;
  if (!descriptor) throw new ConsoleError(400, "unknown_kb");
  return descriptor;
}
