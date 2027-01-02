/**
 * awiki_search：统一检索入口（证据平面 + 默认附带 Wiki 页面命中）。
 * 职责：参数兜底 → RecallEngine.searchEvidence → 可选 RecallEngine.searchWiki（支持页面类型/asOf/上下文过滤）→ 紧凑文本 + DTO。
 * 边界：只读；不注入；向量不可用时 degraded=true 显式标注；includePages=false 退化为纯证据检索。
 * 失败模式：非法参数 AW_BAD_REQUEST；索引不可用 AW_STORE_UNAVAILABLE。
 * 质量属性：FR-09、FR-89、FR-92、REL-05、OBS-02。
 */
import { SEARCH_SCHEMA } from "../contracts/tools";
import { DomainError, okEnvelope } from "../contracts/errors";
import { sanitizeUntrusted, truncateSafe } from "../core/sanitize";
import type { AppliesTo } from "../shared/applicability";
import { PAGE_TYPE_LABELS } from "../shared/page-types";
import {
  DOCUMENT_SOURCE_TYPES,
  describeDocumentSource,
  isDocumentSourceType,
} from "../shared/document-source";
import type { DocumentSourceType } from "../contracts/ports";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optBool, optInt, optStr, reqStr } from "./validate";
import { optToolKb } from "./kb";
import { parseWikiSearchFilters } from "./wiki-search-filters";

export function createSearchTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_search",
    "在证据库中做关键词/混合检索，并默认附带 Wiki 页面命中（includePages=false 可关闭）；页面命中支持 pageType/asOf/language/version/environment 过滤并标注适用性提示；证据片段带 docId#chunkId 与偏移，用于引用与后续 awiki_read/compile。",
    SEARCH_SCHEMA,
    (raw) =>
      guarded(async () => {
        const args = asObject(raw);
        const query = reqStr(args, "query", 1, 500);
        const modeRaw = optStr(args, "mode", 16) ?? "auto";
        if (modeRaw !== "auto" && modeRaw !== "lexical" && modeRaw !== "hybrid") {
          throw new DomainError(
            "AW_BAD_REQUEST",
            "mode 只能为 auto/lexical/hybrid",
            "改用合法 mode",
          );
        }
        const topK = optInt(args, "topK", 1, 10, rt.config.recall.topK) ?? 5;
        const includePages = optBool(args, "includePages", true);
        const docId = optStr(args, "docId", 128);
        const kb = optToolKb(rt.config, optStr(args, "kb", 40));
        const sourceTypeRaw = optStr(args, "sourceType", 32);
        if (sourceTypeRaw !== undefined && !isDocumentSourceType(sourceTypeRaw)) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            `sourceType 只能为 ${DOCUMENT_SOURCE_TYPES.join("/")}`,
            "改用合法来源类型或省略该参数",
          );
        }
        const sourceTypes: DocumentSourceType[] | undefined = sourceTypeRaw
          ? [sourceTypeRaw]
          : undefined;
        const { pageType, asOf, queryContext } = parseWikiSearchFilters(args, "pageType");
        const res = await rt.recall.searchEvidence(query, {
          topK,
          mode: modeRaw,
          ...(docId ? { docId } : {}),
          ...(kb ? { kbIds: [kb] } : {}),
          ...(sourceTypes ? { sourceTypes } : {}),
        });
        const items = res.dto.items;
        const lines = items.map((it, i) => {
          const fact = truncateSafe(
            sanitizeUntrusted(it.snippet).replace(/\s+/g, " ").trim(),
            160,
            "…",
          );
          const heading = truncateSafe(sanitizeUntrusted(it.headingPath || "正文"), 60, "…");
          const sourceTag =
            it.sourceType && it.sourceType !== "file"
              ? ` [${describeDocumentSource(it.sourceType, it.sourceMeta)}]`
              : "";
          return `${i + 1}. [kb:${it.docId}#${it.chunkId}]${sourceTag} ${heading} — ${fact}`;
        });
        const head = items.length
          ? `找到 ${items.length} 条证据（${res.degraded ? "降级模式" : "正常"}）：`
          : "未找到匹配的证据片段；可尝试更具体的关键词或先 awiki_import 导入资料。";
        const evidenceText = lines.length ? `${head}\n${lines.join("\n")}` : head;
        let pages: Array<{
          pageId: string;
          title: string;
          type: string;
          kbId?: string;
          summary: string;
          score: number;
          appliesTo?: AppliesTo;
          applicabilityMismatch?: true;
          applicabilityReasons?: string[];
        }> = [];
        let pagesTotal = 0;
        let wikiRes: Awaited<ReturnType<typeof rt.recall.searchWiki>> | undefined;
        if (includePages) {
          wikiRes = await rt.recall.searchWiki(query, {
            topK: Math.min(3, topK),
            temporalOn: true,
            evidenceMeta: items.map((it) => ({ id: `${it.docId}#${it.chunkId}`, score: it.score })),
            ...(kb ? { kbIds: [kb] } : {}),
            nowMs: rt.now().getTime(),
            ...(pageType ? { pageType } : {}),
            ...(asOf ? { asOf } : {}),
            ...(Object.keys(queryContext).length > 0 ? { queryContext } : {}),
          });
          pagesTotal = wikiRes.total;
          pages = wikiRes.items.map((it) => ({
            pageId: it.pageId,
            title: it.title,
            type: it.type,
            ...(it.kbId ? { kbId: it.kbId } : {}),
            summary: truncateSafe(sanitizeUntrusted(it.summary || ""), 160, "…"),
            score: it.score,
            ...(it.appliesTo ? { appliesTo: it.appliesTo } : {}),
            ...(it.applicabilityMismatch
              ? {
                  applicabilityMismatch: true as const,
                  applicabilityReasons: it.applicabilityReasons ?? [],
                }
              : {}),
          }));
        }
        const pageLines = pages.map((p, i) => {
          const label = PAGE_TYPE_LABELS[p.type as keyof typeof PAGE_TYPE_LABELS] ?? p.type;
          const mismatch = p.applicabilityMismatch
            ? `（适用性提示：${(p.applicabilityReasons ?? []).join("；")}）`
            : "";
          return `${i + 1}. [[${p.pageId}]] ${p.title}（${label}${p.kbId ? `·${p.kbId}` : ""}，score=${p.score.toFixed(3)}）— ${p.summary}${mismatch}`;
        });
        const context = wikiRes?.queryContext ?? queryContext;
        const contextParts = [
          context.language ? `language=${context.language}` : "",
          context.version ? `version=${context.version}` : "",
          context.environment ? `environment=${context.environment}` : "",
          asOf ? `asOf=${asOf}` : "",
        ].filter(Boolean);
        const pageText = includePages
          ? pages.length
            ? `\n\n相关 Wiki 页面（${pages.length}${pagesTotal > pages.length ? ` / 共 ${pagesTotal}` : ""} 个，可用 awiki_memory_search 细查${contextParts.length > 0 ? `；查询上下文：${contextParts.join("，")}` : ""}）：\n${pageLines.join("\n")}`
            : "\n\n未找到相关 Wiki 页面。"
          : "";
        const text = `${evidenceText}${pageText}`;
        if (res.dto.degradedReasons.length > 0) {
          rt.emit({
            ts: rt.now().toISOString(),
            type: "degrade",
            reason: res.dto.degradedReasons.join(","),
            surface: "tool:search",
          });
        }
        return okEnvelope(
          text,
          {
            ...res.dto,
            query,
            ...(kb ? { kb } : {}),
            ...(sourceTypeRaw ? { sourceType: sourceTypeRaw } : {}),
            ...(pageType ? { pageType } : {}),
            ...(asOf ? { asOf } : {}),
            ...(Object.keys(context).length > 0 ? { queryContext: context } : {}),
            ...(includePages
              ? {
                  pages,
                  pagesTotal,
                  pagesTruncated: pagesTotal > pages.length,
                  ...(wikiRes?.ineligiblePageIds?.length
                    ? { ineligiblePageIds: wikiRes.ineligiblePageIds }
                    : {}),
                }
              : {}),
          },
          res.degraded,
        );
      }),
  );
}
