/**
 * 知识库分页、文档分块阅读与宿主模型学习辅助的共享 DTO 叶子模块。
 * 由 `dto.ts` 重导出，避免 `dto.ts` 超过单文件行数门禁并保持类型单一来源。
 */
import type { DocumentSourceType } from "../contracts/ports";
import type { PageTypeDto } from "./page-types";

/** 分页切片元数据：page 为 1 起始页码，totalPages 至少为 1。 */
export interface SlicePaginationDto {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasPrev: boolean;
  hasNext: boolean;
}

export type KnowledgeBaseStudyAction = "summary" | "quiz" | "explain";
export type KnowledgeBaseStudyTarget = "page" | "document";

/** 多轮追问的一轮历史（仅 explain 可用）：由客户端在内存中回传，不落盘、不写入知识库。 */
export interface KnowledgeBaseStudyHistoryTurn {
  question: string;
  answer: string;
}

/** 学习辅助引用锚点（[kb:docId#chunkId]）：同库且经索引校验真实存在，可定位原文片段。 */
export interface KnowledgeBaseStudyCitationDto {
  docId: string;
  chunkId: number;
  /** 可读标签：来源标题（截断）或 docId#chunkId；不含 sourcePath。 */
  label: string;
}

export interface KnowledgeBaseStudyRequestDto {
  targetType: KnowledgeBaseStudyTarget;
  kbId: string;
  pageId?: string;
  docId?: string;
  action: KnowledgeBaseStudyAction;
  question?: string;
  /** 可选的多轮追问历史（仅 explain；最多 4 轮、总字符受预算约束）；旧 Host 忽略该字段。 */
  history?: KnowledgeBaseStudyHistoryTurn[];
}

/** 学习辅助只读结果（POST /kb/study）：不持久化、不写入知识库，不含 sourcePath。 */
export interface KnowledgeBaseStudyResultDto {
  targetType: KnowledgeBaseStudyTarget;
  kbId: string;
  targetId: string;
  title: string;
  action: KnowledgeBaseStudyAction;
  content: string;
  provider: string;
  model: string;
  generatedAt: string;
  notice: string;
  degraded: string[];
  /** v0.8.0 起由 Host 从输出中确定性提取并校验的引用锚点；旧 Host 缺省。 */
  citations?: KnowledgeBaseStudyCitationDto[];
  /** v0.8.0 起实际采用的追问历史轮数；旧 Host 缺省。 */
  historyUsed?: number;
}

/** 跨实体导航用的页面摘要（v0.15.0）：文档被引用页面/页面被引用页面共用，仅白名单元数据。 */
export interface KnowledgeBaseRelatedPageDto {
  pageId: string;
  title: string;
  type: PageTypeDto;
}

export interface KnowledgeBaseDocumentChunkDto {
  chunkId: number;
  ordinal: number;
  headingPath: string;
  content: string;
}

/** 只读文档详情（/kb/document?kb=&docId=&page=&limit=）：按块分页，不暴露 sourcePath。 */
export interface KnowledgeBaseDocumentDetailDto {
  kbId: string;
  docId: string;
  title: string;
  sourceName: string;
  sourceType: DocumentSourceType;
  sourceLabel: string;
  importedAt: string;
  chunkCount: number;
  totalChars: number;
  chunks: KnowledgeBaseDocumentChunkDto[];
  pagination: SlicePaginationDto;
  degraded: string[];
  /** v0.8.0 起按 chunkId 定位命中时回显的目标片段；未传 chunkId 的请求缺省（旧 Host 同样缺省）。 */
  focusChunkId?: number;
  /** 引用此文档的同库页面（v0.15.0，FR-86，最多 20 条）；旧 Host 缺省时客户端隐藏该区块。 */
  relatedPages?: KnowledgeBaseRelatedPageDto[];
}

/** 页面质量四维键（v0.17.0 FR-90，与 engines/quality.ts 同序同义）。 */
export type KnowledgeBaseQualityDimensionDto =
  | "completeness"
  | "traceability"
  | "freshness"
  | "connectivity";

export interface KnowledgeBasePageQualityDimensionDto {
  key: KnowledgeBaseQualityDimensionDto;
  score: number;
  max: number;
}

export interface KnowledgeBasePageQualityHintDto {
  dimension: KnowledgeBaseQualityDimensionDto;
  code: string;
  text: string;
}

/** 单页质量诊断（/kb/page 与 awiki_read 共用，只读确定性；旧 Host 缺省）。 */
export interface KnowledgeBasePageQualityDto {
  score: number;
  grade: "A" | "B" | "C" | "D";
  weak: KnowledgeBaseQualityDimensionDto[];
  dimensions: KnowledgeBasePageQualityDimensionDto[];
  hints: KnowledgeBasePageQualityHintDto[];
}
