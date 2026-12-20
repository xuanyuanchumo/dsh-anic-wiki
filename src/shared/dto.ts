/**
 * Host/Client 共享 DTO 类型。
 * 职责：字段命名唯一真相源，供工具、只读 API 与 React 视图使用。
 * 边界：纯类型/常量，无 Node/DOM 依赖。
 * 失败模式：N/A。
 * 质量属性：FR-28、MNT-01。
 */
import type { KnowledgeBaseSummaryDto } from "./knowledge-bases";

export type { KnowledgeBaseSummaryDto } from "./knowledge-bases";

export interface SearchItemDto {
  docId: string;
  chunkId: number;
  headingPath: string;
  snippet: string;
  score: number;
  offsets: { start: number; end: number };
}

export interface SearchResultDto {
  items: SearchItemDto[];
  truncated: boolean;
  degradedReasons: string[];
}

export interface RecallTraceItem {
  traceId: string;
  sessionHash: string;
  turn: number;
  route: "evidence" | "wiki" | "both" | "none";
  reason: string;
  latencyMs: number;
  tokens: { evidence: number; wiki: number; total: number };
  droppedIds: string[];
  droppedPlanes?: "wiki" | "evidence" | "both" | null;
  degraded: boolean;
  createdAt: string;
  /** 本次召回生效的知识库范围；缺省/空数组表示全部知识库。 */
  kbScope?: string[];
}

export interface RecallTraceDto {
  items: RecallTraceItem[];
}

export interface ProposalItemDto {
  proposalId: string;
  kind: "chronicle" | "page" | "repair";
  targetPageId: string;
  origin: string;
  status: "pending" | "committed" | "denied" | "expired";
  summary: string;
  createdAt: string;
  sources: string[];
  /** 提案目标知识库（旧提案缺省时由页面/类型推断）。 */
  kbId?: string;
}

export interface ProposalDto {
  items: ProposalItemDto[];
  truncated: boolean;
  degraded: string[];
}

export interface StatusDto {
  version: string;
  host: {
    version: string;
    caps: { available: number; total: number; missing: string[] };
    degraded: string[];
  };
  evidence: {
    backend: "sqlite-fts5" | "memory" | "unavailable";
    documents: number;
    chunks: number;
  };
  compilation: {
    vault: "fs" | "memory" | "unavailable";
    pages: number;
    proposalsPending: number;
  };
  observability: {
    enabled: boolean;
    retentionDays: number;
  };
  tools: {
    registered: number;
    failed: number;
  };
  lastRecall: RecallTraceItem | null;
  degraded: string[];
  ui: {
    enabled: boolean;
    reason: string;
  };
  /** 多知识库注册表与计数摘要；旧 Host 可缺省，客户端回退内置三类。 */
  knowledgeBases?: KnowledgeBaseSummaryDto[];
  /** 当前生效的默认写入与逐轮召回范围摘要；旧 Host 可缺省。 */
  knowledgeBaseConfig?: {
    defaultWrite: string;
    /** 空数组表示全部知识库。 */
    recallScope: string[];
  };
}

export const UI_ROUTES = {
  status: "/status",
  search: "/search",
  recall: "/recall",
  proposals: "/proposals",
} as const;

export type UiRoute = keyof typeof UI_ROUTES;

export interface UiApiErrorDto {
  ok: false;
  code: string;
  text: string;
  fix: string;
}
