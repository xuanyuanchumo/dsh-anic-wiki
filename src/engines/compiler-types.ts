/**
 * 编译器输入/输出类型（从 compiler.ts 拆出，避免主实现文件过长）。
 * 边界：纯类型与标签清洗函数，不访问存储/宿主。
 */
import type { AppliesTo } from "../shared/applicability";
import type { DraftLlmSuggestion, PageRecord, ProposalRecord } from "../contracts/ports";
import { sanitizeInlineText } from "../core/sanitize";
import type { CompileEvidence } from "./compiler-facts";
import type { ValidationIssue } from "./compiler-validation";

export function cleanLabels(values: string[] | undefined, maxItems = 20): string[] {
  const out: string[] = [];
  if (!Array.isArray(values)) return out;
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const label = sanitizeInlineText(raw, 80);
    if (!label || out.includes(label)) continue;
    out.push(label);
    if (out.length >= maxItems) break;
  }
  return out;
}

export interface CompileInput {
  summary?: string;
  evidence?: CompileEvidence[];
  targetPageId?: string;
  title?: string;
  type?: PageRecord["type"];
  aliases?: string[];
  tags?: string[];
  relatedPageIds?: string[];
  /** 是否请求宿主 LLM 增强（默认 false；仅在 llmEnabled 且 llm 端口可用时生效）。 */
  useLlm?: boolean;
  /** 目标知识库；缺省保留现有页面归属，新页面取 defaultKbId；自动 slug 跨库冲突时追加 kbId 限定。 */
  kbId?: string;
  /** 适用性/版本治理字段；缺省沿用现有页面值。 */
  appliesTo?: AppliesTo;
  validFrom?: string;
  validUntil?: string;
  supersededBy?: string;
  /** 仅当调用方确认整份证据文档已替换时设置：豁免该文档旧来源引用的 unseen_overwrite 覆盖检查。 */
  allowReplaceSourcesOfDocId?: string;
  /** 只读编译预览：不调用 LLM、不写 ErrorBook、不保存提案（工作台编译页使用）。 */
  preview?: boolean;
}

export interface CompileResult {
  ok: boolean;
  proposal?: ProposalRecord;
  validation: { ok: boolean; errors: ValidationIssue[] };
  relatedPageIds?: string[];
  degraded?: boolean;
  llmReason?: string;
  llmSuggestions?: DraftLlmSuggestion[];
}

export interface CompileFromChunksInput extends Omit<CompileInput, "evidence"> {
  docId: string;
  chunkIds: number[];
  /** 证据文档已整体替换（如工作区事实基线更新）：豁免同文档旧来源引用检查。 */
  replaceDocumentSources?: boolean;
  wikiIndex: {
    getChunk: (
      docId: string,
      chunkId: number,
    ) => Promise<{ content: string; contentHash: string; headingPath: string } | undefined>;
  };
}
