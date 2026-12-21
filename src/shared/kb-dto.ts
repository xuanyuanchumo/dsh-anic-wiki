/**
 * 知识库分页、文档分块阅读与宿主模型学习辅助的共享 DTO 叶子模块。
 * 由 `dto.ts` 重导出，避免 `dto.ts` 超过单文件行数门禁并保持类型单一来源。
 */
import type { DocumentSourceType } from "../contracts/ports";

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

export interface KnowledgeBaseStudyRequestDto {
  targetType: KnowledgeBaseStudyTarget;
  kbId: string;
  pageId?: string;
  docId?: string;
  action: KnowledgeBaseStudyAction;
  question?: string;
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
}
