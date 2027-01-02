/**
 * 知识库只读 HTTP 子路由：/kb（分页清单）、/kb/page（页面详情）、/kb/document（文档分页详情）。
 * 职责：查询参数解析/夹取、知识库与 ID 校验、服务缺失 503、统一 JSON 输出。
 * 边界：仅 GET/HEAD 读取；不触达写入/审批/删除；错误由上层 web-routes 统一映射。
 * 质量属性：FR-39、FR-40、SEC-03、SEC-06、COMPAT-02。
 */
import type { ServerResponse } from "node:http";
import type {
  KnowledgeBaseDetailDto,
  KnowledgeBaseDetailFilters,
  KnowledgeBaseDocumentDetailDto,
  KnowledgeBasePageDetailDto,
} from "../shared/dto";
import { BUILTIN_KNOWLEDGE_BASES, normalizeKnowledgeBaseId } from "../shared/knowledge-bases";
import { DOCUMENT_SOURCE_TYPES } from "../shared/document-source";
import { PAGE_TYPE_SET } from "../shared/page-types";
import { KB_LIST_QUERY_MAX_CHARS, normalizeKbListKeyword } from "../shared/kb-list-filter";
import { parseIntParam } from "../shared/ui-api";

const DOCUMENT_SOURCE_TYPE_SET: ReadonlySet<string> = new Set(DOCUMENT_SOURCE_TYPES);

export interface KbReadServices {
  /** 单知识库详情（分页页面/文档清单，不暴露本地路径）；缺失时返回 503。 */
  kb?(
    kbId: string,
    limit: number,
    page?: number,
    docPage?: number,
    filters?: KnowledgeBaseDetailFilters,
  ): Promise<KnowledgeBaseDetailDto>;
  /** 单页只读正文（/kb/page?kb=&pageId=）；缺失时返回 503。 */
  kbPage?(kbId: string, pageId: string): Promise<KnowledgeBasePageDetailDto>;
  /** 单文档只读分页正文（/kb/document?kb=&docId=&page=&limit=&chunkId=）；缺失时返回 503。 */
  kbDocument?(
    kbId: string,
    docId: string,
    page?: number,
    limit?: number,
    focusChunkId?: number,
  ): Promise<KnowledgeBaseDocumentDetailDto>;
}

export interface KbRouteContext {
  sub: string;
  url: URL;
  headOnly: boolean;
  res: ServerResponse;
  services: KbReadServices;
  knownKbIds: () => readonly string[];
  sendJson: (
    res: ServerResponse,
    status: number,
    body: unknown,
    headOnly?: boolean,
    extraHeaders?: Record<string, string>,
  ) => void;
}

const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
const DOC_ID_RE = /^[a-f0-9]{16}$/;

function parseKbParam(
  raw: string,
  knownKbIds: () => readonly string[],
): { kb?: string; invalid: boolean } {
  const trimmed = raw.trim();
  let known: readonly string[] = BUILTIN_KNOWLEDGE_BASES.map((kb) => kb.id);
  try {
    const loaded = knownKbIds();
    if (loaded.length > 0) known = loaded;
  } catch {
    /* 回退内置三类 */
  }
  if (!trimmed || trimmed.toLowerCase() === "all") return { invalid: false };
  const normalized = normalizeKnowledgeBaseId(trimmed);
  if (!normalized || !known.includes(normalized)) return { invalid: true };
  return { kb: normalized, invalid: false };
}

/** 处理 /kb、/kb/page、/kb/document；调用方已确认 sub 属于三者之一。 */
export async function handleKbReadRoute(ctx: KbRouteContext): Promise<void> {
  const { sub, url, headOnly, res, services, knownKbIds, sendJson } = ctx;
  const parsedKb = parseKbParam(url.searchParams.get("kb") ?? "", knownKbIds);
  if (sub === "/kb/page" || sub === "/kb/document" || sub === "/kb") {
    if (parsedKb.invalid) {
      sendJson(res, 400, { error: "unknown_kb" }, headOnly);
      return;
    }
  }
  if (sub === "/kb/page") {
    if (!parsedKb.kb) {
      sendJson(res, 400, { error: "unknown_kb" }, headOnly);
      return;
    }
    const pageId = (url.searchParams.get("pageId") ?? "").trim();
    if (!PAGE_ID_RE.test(pageId)) {
      sendJson(res, 400, { error: "invalid_page_id" }, headOnly);
      return;
    }
    if (!services.kbPage) {
      sendJson(res, 503, { error: "unavailable" }, headOnly);
      return;
    }
    sendJson(res, 200, await services.kbPage(parsedKb.kb, pageId), headOnly);
    return;
  }
  if (sub === "/kb/document") {
    if (!parsedKb.kb) {
      sendJson(res, 400, { error: "unknown_kb" }, headOnly);
      return;
    }
    const docId = (url.searchParams.get("docId") ?? "").trim().toLowerCase();
    if (!DOC_ID_RE.test(docId)) {
      sendJson(res, 400, { error: "invalid_doc_id" }, headOnly);
      return;
    }
    if (!services.kbDocument) {
      sendJson(res, 503, { error: "unavailable" }, headOnly);
      return;
    }
    const rawChunkId = url.searchParams.get("chunkId");
    let focusChunkId: number | undefined;
    if (rawChunkId !== null && rawChunkId.trim() !== "") {
      const trimmed = rawChunkId.trim();
      const parsedChunkId = /^\d+$/.test(trimmed) ? Number(trimmed) : Number.NaN;
      if (
        !Number.isSafeInteger(parsedChunkId) ||
        parsedChunkId < 0 ||
        parsedChunkId > 999_999_999
      ) {
        sendJson(res, 400, { error: "invalid_chunk_id" }, headOnly);
        return;
      }
      focusChunkId = parsedChunkId;
    }
    const page = parseIntParam(url.searchParams.get("page"), 1, 9999);
    const limit = parseIntParam(url.searchParams.get("limit"), 3, 10);
    const docArgs: [string, string, number, number, number?] = [parsedKb.kb, docId, page, limit];
    if (focusChunkId !== undefined) docArgs.push(focusChunkId);
    sendJson(res, 200, await services.kbDocument(...docArgs), headOnly);
    return;
  }
  if (sub === "/kb") {
    if (!parsedKb.kb) {
      sendJson(res, 400, { error: "unknown_kb" }, headOnly);
      return;
    }
    if (!services.kb) {
      sendJson(res, 503, { error: "unavailable" }, headOnly);
      return;
    }
    const limit = parseIntParam(url.searchParams.get("limit"), 20, 50);
    const page = parseIntParam(url.searchParams.get("page"), 1, 9999);
    const docPage = parseIntParam(url.searchParams.get("docPage"), 1, 9999);
    const pageType = (url.searchParams.get("pageType") ?? "").trim();
    const documentSourceType = (url.searchParams.get("docType") ?? "").trim();
    const rawKeyword = (url.searchParams.get("q") ?? "").trim();
    if (Array.from(rawKeyword).length > KB_LIST_QUERY_MAX_CHARS) {
      sendJson(res, 400, { error: "invalid_filter" }, headOnly);
      return;
    }
    if (pageType && !PAGE_TYPE_SET.has(pageType)) {
      sendJson(res, 400, { error: "invalid_filter" }, headOnly);
      return;
    }
    if (documentSourceType && !DOCUMENT_SOURCE_TYPE_SET.has(documentSourceType)) {
      sendJson(res, 400, { error: "invalid_filter" }, headOnly);
      return;
    }
    const keyword = normalizeKbListKeyword(rawKeyword);
    if (pageType || documentSourceType || keyword) {
      const filters: KnowledgeBaseDetailFilters = {
        ...(pageType ? { pageType } : {}),
        ...(documentSourceType ? { documentSourceType } : {}),
        ...(keyword ? { keyword } : {}),
      };
      sendJson(res, 200, await services.kb(parsedKb.kb, limit, page, docPage, filters), headOnly);
      return;
    }
    sendJson(res, 200, await services.kb(parsedKb.kb, limit, page, docPage), headOnly);
  }
}
