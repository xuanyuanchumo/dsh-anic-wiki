/**
 * 端口接口（六边形边界）：证据索引、向量 lane、Wiki 存储、活动 sink。
 * 职责：engines 只依赖端口，不依赖具体适配器或宿主。
 * 边界：L0 纯类型；无 Node/DOM 导入。
 * 失败模式：实现方以 throw 表达基础设施错误，由调用方映射到错误信封。
 * 质量属性：EXT-01、EXT-02、MNT-02。
 */
import type { ActivityEvent } from "./events";
import type { AppliesTo } from "../shared/applicability";

export type DocumentSourceType =
  | "file"
  | "web"
  | "workspace_scan"
  | "session_review"
  | "offline"
  | "pack";

/** 知识包条目的知识类型（可选元数据，v0.13.0 起）：技能/概念/参考。 */
export type PackDocType = "skill" | "concept" | "reference";

export interface DocumentSourceMeta {
  sourceUrl?: string;
  requestedUrl?: string;
  siteDomain?: string;
  pageTitle?: string;
  fetchedAt?: string;
  statusCode?: number;
  truncated?: boolean;
  contentType?: string;
  workspaceName?: string;
  workspaceHash?: string;
  capturedAt?: string;
  scannedFiles?: string[];
  extractTool?: string;
  /** 知识包来源元数据（外部知识包导入时写入）。 */
  packId?: string;
  packVersion?: string;
  packEntryHash?: string;
  /** 知识包条目知识类型（skill/concept/reference）；缺省视为参考。 */
  packDocType?: PackDocType;
}

export interface ChunkInput {
  ordinal: number;
  headingPath: string;
  content: string;
  contentHash: string;
  start: number;
  end: number;
}

export interface DocumentInput {
  docId: string;
  sourcePath: string;
  sourceName: string;
  sha256: string;
  byteSize: number;
  chunks: ChunkInput[];
  /** 所属知识库；缺省按 general 处理（兼容旧调用方）。 */
  kbId?: string;
  /** 来源类型；缺省按 file 处理（兼容旧调用方）。 */
  sourceType?: DocumentSourceType;
  /** 受控来源元数据（站点/抓取时间/工作区哈希等；不含本地绝对路径）。 */
  sourceMeta?: DocumentSourceMeta;
}

export interface StoredDocument {
  docId: string;
  sourceName: string;
  sourcePath: string;
  sha256: string;
  byteSize: number;
  chunkCount: number;
  importedAt: string;
  /** 所属知识库；旧索引升级后默认 general。 */
  kbId?: string;
  /** 来源类型；旧索引升级后默认 file。 */
  sourceType?: DocumentSourceType;
  sourceMeta?: DocumentSourceMeta;
}

export interface StoredChunk extends ChunkInput {
  docId: string;
  chunkId: number;
}

export interface SearchHit {
  docId: string;
  chunkId: number;
  ordinal: number;
  headingPath: string;
  content: string;
  start: number;
  end: number;
  score: number;
  rawScore: number;
}

export interface SearchQuery {
  query: string;
  topK: number;
  docId?: string;
  /** 限定知识库范围；undefined 表示全部，空数组表示无结果。 */
  kbIds?: string[];
  /** 限定来源类型；undefined 表示全部，空数组表示无结果。 */
  sourceTypes?: DocumentSourceType[];
}

export interface LexicalIndex {
  readonly kind: "sqlite-fts5" | "memory";
  open(): Promise<void>;
  close(): void;
  replaceDocument(doc: DocumentInput, importedAt: string): Promise<void>;
  /** 可选：删除文档及其全部片段；返回是否删除了已有文档。缺省视为不支持（旧索引实现兼容）。 */
  deleteDocument?(docId: string): Promise<boolean>;
  hasDocument(docId: string): Promise<boolean>;
  getDocument(docId: string): Promise<StoredDocument | undefined>;
  listDocuments(): Promise<StoredDocument[]>;
  getChunk(docId: string, chunkId: number): Promise<StoredChunk | undefined>;
  listChunks(docId: string): Promise<StoredChunk[]>;
  search(query: SearchQuery): Promise<SearchHit[]>;
  documentCount(): Promise<number>;
  chunkCount(): Promise<number>;
  indexHash(): Promise<string>;
  clear(): Promise<void>;
}

export interface PageRecord {
  pageId: string;
  title: string;
  type: import("../shared/page-types").PageTypeDto;
  aliases: string[];
  tags: string[];
  summary: string;
  body: string;
  sources: string[];
  updated: string;
  contentHash: string;
  sha256: string;
  /** 所属知识库；缺省按页面类型推断（project → project，其余 general）。 */
  kbId?: string;
  /** 适用范围（语言/版本范围/环境），用于检索软降权与健康巡检。 */
  appliesTo?: AppliesTo;
  /** 生效起始时点（ISO），as-of 查询过滤。 */
  validFrom?: string;
  /** 失效时点（ISO，<= 查询时点则不再活跃）。 */
  validUntil?: string;
  /** 被同库页面取代时指向新页面 ID（设置即视为不活跃）。 */
  supersededBy?: string;
  /** 归档标记（软删除）：归档后不参与检索/召回/质量统计，可经 awiki_lifecycle 恢复。 */
  archived?: boolean;
}

export interface PagePatch {
  operation: "create" | "update" | "append";
  title: string;
  type: PageRecord["type"];
  aliases: string[];
  tags: string[];
  summary: string;
  body: string;
  sources: string[];
  /** true=以 patch.sources 整组替换现有来源（生命周期编辑/清空）；缺省/ false=与现有来源并集（编译/追加向后兼容）。 */
  replaceSources?: boolean;
  /** 目标知识库；缺省保留现有页面归属，新页面按类型推断。 */
  kbId?: string;
  /** 适用范围；提案/更新未提供时沿用现有页面值。 */
  appliesTo?: AppliesTo;
  validFrom?: string;
  validUntil?: string;
  supersededBy?: string;
  /** true=归档，false=恢复，未提供=沿用现有页面值（与适用性字段合并语义一致）。 */
  archived?: boolean;
}

export interface ProposalRecord {
  proposalId: string;
  kind: "chronicle" | "page" | "repair";
  targetPageId: string;
  baseSha256: string | null;
  patch: PagePatch;
  sources: string[];
  summary: string;
  origin: "capture" | "memory_save" | "compile" | "lint" | "session_review" | "lifecycle";
  originRef: string;
  status: "pending" | "committed" | "denied" | "expired";
  createdAt: string;
  expiresAt: string;
  /** 提案归属知识库（可由 patch.kbId 回填）。 */
  kbId?: string;
}

/** 原始页面来源记录：供 lint 校验未归一化的 frontmatter 与文件名一致性。 */
export interface PageSourceRecord {
  page: PageRecord;
  /** 原始 Markdown；缺省时 lint 不能校验 frontmatter 原文。 */
  raw?: string;
  /** 仅由文件名推导的页面 ID（不含 frontmatter pageId）。 */
  filePageId?: string;
}

export interface WikiStore {
  readonly kind: "fs" | "memory";
  listPages(): Promise<PageRecord[]>;
  /** 可选：返回原始 Markdown 与文件名推导 ID；缺省时 lint 退化为仅校验归一化 PageRecord。 */
  listPageSources?(): Promise<PageSourceRecord[]>;
  getPage(pageId: string): Promise<PageRecord | undefined>;
  readIndex(): Promise<string | undefined>;
  writeIndex(content: string): Promise<void>;
  commit(proposal: ProposalRecord, nowIso: string): Promise<{ pageId: string; sha256: string }>;
}

export interface VectorLane {
  readonly kind: "none" | "embedding";
  search(
    query: string,
    topK: number,
  ): Promise<Array<{ docId: string; chunkId: number; score: number }>>;
}

export interface CompileLlmRequest {
  title: string;
  summary: string;
  facts: string[];
  sources: string[];
  relatedPageIds: string[];
}

export interface CompileLlmEnhancement {
  summary?: string;
  facts?: string[];
}

export type CompileLlmEnhanceResult =
  | {
      ok: true;
      value: CompileLlmEnhancement;
      provider: string;
      model: string;
    }
  | { ok: false; reason: string };

export interface DraftLlmValidationRequest {
  pageId: string;
  title: string;
  body: string;
  sources: string[];
  relatedPages: Array<{ pageId: string; summary: string }>;
}

export interface DraftLlmSuggestion {
  errorType: "llm_content" | "llm_consistency";
  detail: string;
}

export type DraftLlmValidateResult =
  | {
      ok: true;
      suggestions: DraftLlmSuggestion[];
      provider: string;
      model: string;
    }
  | { ok: false; reason: string };

/** 宿主 LLM 增强端口（引擎只依赖此接口，不直接访问宿主 ctx）。 */
export interface LlmEnhancer {
  readonly available: boolean;
  enhanceCompile(request: CompileLlmRequest): Promise<CompileLlmEnhanceResult>;
  validateDraft(request: DraftLlmValidationRequest): Promise<DraftLlmValidateResult>;
}

export interface DocumentExtractRequest {
  format: "docx" | "pdf";
  realPath: string;
  sourceName: string;
  /** 可选协作取消信号：宿主工具中止或插件卸载/热重载时触发。 */
  signal?: AbortSignal;
}

export type DocumentExtractResult =
  | { ok: true; text: string; tool: string }
  | { ok: false; reason: string };

/** 可选二进制文档提取端口（默认无适配器 → docx/pdf 返回 AW_IMPORT_UNSUPPORTED）。 */
export interface DocumentExtractor {
  readonly kind: "subprocess" | "none";
  readonly available: boolean;
  /** 可选按格式能力查询；缺省等价于 available，用于内置 DOCX 回退等部分能力。 */
  canExtract?(format: "docx" | "pdf"): boolean;
  extract(request: DocumentExtractRequest): Promise<DocumentExtractResult>;
}

export interface ActivitySink {
  emit(event: ActivityEvent): void;
  flush(): Promise<void>;
  close(): Promise<void>;
}

export interface Clock {
  now(): Date;
}

export interface IdFactory {
  next(prefix: string): string;
}

export interface QueueItem {
  key: string;
  sessionHash: string;
  turn: number;
  seq: number;
  state: "pending" | "running" | "done" | "failed" | "dead";
  attempts: number;
  leaseUntil?: number;
  reason: string;
  enqueuedAt: string;
  /** 目标知识库；旧队列条目缺省时由提案构建回退 general。 */
  kbId?: string;
  userText?: string;
  assistantText?: string;
}

export interface GraphPage {
  pageId: string;
  body: string;
}
