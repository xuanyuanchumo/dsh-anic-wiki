/**
 * 导入服务公共类型：文件/网页/合成基线导入计划与结果（从 import-service.ts 拆出）。
 * 边界：纯类型与端口；不访问文件系统/宿主。
 */
import type { DocumentSourceMeta, DocumentSourceType } from "../contracts/ports";

export type ImportFormat = "auto" | "md" | "txt" | "json" | "yaml" | "docx" | "pdf";

export interface ImportResult {
  docId: string;
  sourceName: string;
  chunks: number;
  indexed: boolean;
  sha256: string;
  outcome: "imported" | "replaced" | "unchanged";
  degraded: boolean;
  /** 文档所属知识库。 */
  kbId: string;
  /** 来源类型（file/web/workspace_scan/session_review）。 */
  sourceType: DocumentSourceType;
  /** 受控来源元数据（不含本地绝对路径与凭据）。 */
  sourceMeta: DocumentSourceMeta;
}

/** 已通过守卫与幂等/冲突检查、可执行（同步或后台）的导入计划。 */
export interface PreparedImport {
  kind: "ready";
  format: Exclude<ImportFormat, "auto">;
  /** 文件为真实路径；网页为最终 URL；合成基线为 `workspace:<hash>`（不暴露本机路径）。 */
  realPath: string;
  sourceName: string;
  bytes: Uint8Array;
  sha256: string;
  docId: string;
  byteSize: number;
  existing: boolean;
  replace: boolean;
  kbId: string;
  sourceType: DocumentSourceType;
  sourceMeta: DocumentSourceMeta;
  /** 已预处理正文（网页 HTML→文本/工作区基线）；存在时 executeImport 不再走文件抽取。 */
  preprocessedText?: string;
}

export type ImportPlan = { kind: "unchanged"; result: ImportResult } | PreparedImport;

/** 宿主可选 ctx.web.fetch 的规范化结果（由 host 适配器包装异常）。 */
export type WebFetchOutcome =
  | {
      ok: true;
      url: string;
      statusCode: number;
      kind: "html" | "text";
      content: string;
      truncated: boolean;
    }
  | { ok: false; reason: string; code?: string };

export interface WebFetcher {
  fetch(url: string, signal?: AbortSignal): Promise<WebFetchOutcome>;
}
