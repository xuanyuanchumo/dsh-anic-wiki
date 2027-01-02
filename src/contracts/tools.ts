/**
 * 工具 schema 单类型快照与公共参数定义。
 * 职责：保证 JSON Schema type 恒为单字符串，并可被 measure-schemas 静态分析。
 * 边界：L0 无条件逻辑；只导出纯对象。
 * 失败模式：N/A。
 * 质量属性：COMPAT-04、MNT-02、FR-27。
 */
import { DOCUMENT_SOURCE_LABELS, DOCUMENT_SOURCE_TYPES } from "../shared/document-source";
import { PAGE_TYPES } from "../shared/page-types";

export const TOOL_NAMES = [
  "awiki_search",
  "awiki_read",
  "awiki_status",
  "awiki_import",
  "awiki_memory_search",
  "awiki_memory_save",
  "awiki_explain",
  "awiki_compile",
  "awiki_lint",
  "awiki_feedback",
  "awiki_storage",
  "awiki_proposal",
  "awiki_lifecycle",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export type JsonSchema = Record<string, unknown>;

export function objectSchema(
  properties: Record<string, JsonSchema>,
  required: string[] = [],
): JsonSchema {
  return {
    type: "object",
    additionalProperties: false,
    properties,
    ...(required.length ? { required } : {}),
  };
}

export const SEARCH_SCHEMA = objectSchema(
  {
    query: { type: "string", description: "检索词或问题（1-500 字符）" },
    mode: {
      type: "string",
      enum: ["auto", "lexical", "hybrid"],
      description: "检索模式，默认 auto",
    },
    topK: { type: "integer", description: "返回条数 1-10，默认 5" },
    docId: { type: "string", description: "限定文档 ID" },
    kb: { type: "string", description: "限定知识库 ID（general/experience/project 或自定义）" },
    sourceType: {
      type: "string",
      enum: [...DOCUMENT_SOURCE_TYPES],
      description: `限定来源类型：${DOCUMENT_SOURCE_TYPES.map((t) => `${t} ${DOCUMENT_SOURCE_LABELS[t]}`).join("、")}`,
    },
    includePages: {
      type: "boolean",
      description: "是否同时返回 Wiki 页面命中（默认 true；false 仅证据片段）",
    },
    pageType: {
      type: "string",
      enum: [...PAGE_TYPES],
      description: "仅供 Wiki 页面命中：按页面类型筛选（如 skill）",
    },
    asOf: {
      type: "string",
      description: "仅供 Wiki 页面命中：查询时点（ISO 日期/时间），过滤未生效/已失效/被取代页面",
    },
    language: {
      type: "string",
      description: "仅供 Wiki 页面命中：显式语言/运行时上下文（缺省从 query 保守推断）",
    },
    version: {
      type: "string",
      description: "仅供 Wiki 页面命中：显式版本上下文（不匹配仅软降权并标注）",
    },
    environment: {
      type: "string",
      description: "仅供 Wiki 页面命中：显式环境上下文（如 browser/node/docker）",
    },
  },
  ["query"],
);

export const READ_SCHEMA = objectSchema({
  docId: { type: "string", description: "文档 ID（与 pageId 二选一）；读取证据片段" },
  pageId: {
    type: "string",
    description:
      "Wiki 页面 pageId（与 docId 二选一）；读取页面正文并附带四维质量诊断与修复建议（FR-90）",
  },
  chunkId: { type: "integer", description: "docId 模式块序号（0-based）" },
  offset: { type: "integer", description: "块内/文档/页面字符偏移（≥0）" },
  length: {
    type: "integer",
    description: "读取长度（docId 模式 1-2400 默认 1200；pageId 模式 1-20000 默认 8000）",
  },
});

export const STATUS_SCHEMA = objectSchema({});

export const STORAGE_SCHEMA = objectSchema(
  {
    action: {
      type: "string",
      enum: ["status", "import-packs", "rebuild", "commit", "sync", "backup", "migrate"],
      description:
        "存储维护动作：status 查询、import-packs 导入知识包、rebuild 由快照重建索引、commit 提交知识变更到本地 git、sync 与远端同步、backup 导出备份 tar.gz、migrate 预览或确认迁移到新数据根",
    },
    message: { type: "string", description: "commit 动作的可选提交说明（≤200 字符）" },
    targetRoot: {
      type: "string",
      description: "migrate 目标数据根目录（必须位于授权根内且不存在或为空）",
    },
    targetMode: {
      type: "string",
      enum: ["local", "git"],
      description: "migrate 目标存储模式（缺省沿用当前模式）",
    },
    confirm: {
      type: "boolean",
      description: "migrate 是否确认执行复制（缺省 false 仅返回预览与 planToken）",
    },
    planToken: {
      type: "string",
      description: "migrate 预览返回的确认 token，确认时必须原样携带",
    },
  },
  ["action"],
);

export const PROPOSAL_SCHEMA = objectSchema({
  proposalId: {
    type: "string",
    description: "待审提案 ID；省略时列出当前待审提案（最多 20 条）",
  },
});
