/**
 * awiki_memory_search：Wiki 页面检索（结构化权重 + 图扩散 + 时间衰减 + 证据/RRF）+ 可选证据补充。
 * 职责：返回页面 ID、标题、类型、摘要、分数、链接与来源；只读；与 RecallEngine.searchWiki 共用算法。
 * 边界：不自动创建页面；不返回整页正文（正文用 awiki_read 或证据工具）。
 * 失败模式：非法参数 AW_BAD_REQUEST；查询为空词项时返回空集而非错误。
 * 质量属性：FR-13、REL-05。
 */
import { objectSchema } from "../contracts/tools";
import { DomainError, okEnvelope } from "../contracts/errors";
import { extractWikilinks } from "../core/graph";
import { truncateSafe } from "../core/sanitize";
import { pageKnowledgeBaseId } from "../shared/knowledge-bases";
import { normalizeIsoTimestamp, parseVersion, sanitizeQueryContext } from "../shared/applicability";
import { isPageType, PAGE_TYPE_LABELS, PAGE_TYPES } from "../shared/page-types";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optBool, optInt, optStr, reqStr } from "./validate";
import { optToolKb } from "./kb";

const MEMORY_SEARCH_SCHEMA = objectSchema(
  {
    query: { type: "string", description: "查询关键词或问题（1-500 字符）" },
    topK: { type: "integer", description: "返回页面上限（1-10，默认 3）" },
    includeEvidence: {
      type: "boolean",
      description: "是否附带证据片段并参与证据 RRF 融合，默认 true",
    },
    kb: { type: "string", description: "限定知识库 ID（缺省检索全部）" },
    type: {
      type: "string",
      enum: [...PAGE_TYPES],
      description: "限定页面类型（如 skill 查询技能/操作步骤页）",
    },
    asOf: {
      type: "string",
      description: "查询时点（ISO 日期/时间，如 2026-01-01）；过滤该时点未生效/已失效/被取代的页面",
    },
    language: {
      type: "string",
      description: "显式语言/运行时上下文（如 java/node/react；缺省从 query 保守推断）",
    },
    version: {
      type: "string",
      description: "显式版本上下文（如 17 或 21.0.1）；版本不匹配仅软降权并标注",
    },
    environment: { type: "string", description: "显式环境上下文（如 browser/node/docker）" },
  },
  ["query"],
);

export function createMemorySearchTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_memory_search",
    "检索已编译 Wiki 页面（标题/别名/标签/摘要/正文打分 + 图扩散 + 时间衰减 + RRF），可附带证据片段；支持按页面类型筛选（程序性/操作步骤问题优先 type=skill，技能页规范含 Procedure/Verification）；只读。",
    MEMORY_SEARCH_SCHEMA,
    (raw) =>
      guarded(async () => {
        const args = asObject(raw);
        const query = reqStr(args, "query", 1, 500);
        const topK = optInt(args, "topK", 1, 10, 3) ?? 3;
        const includeEvidence = optBool(args, "includeEvidence", true);
        const kb = optToolKb(rt.config, optStr(args, "kb", 40));
        const kbIds = kb ? [kb] : undefined;
        const rawType = optStr(args, "type", 20);
        if (rawType !== undefined && !isPageType(rawType)) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            `未知页面类型：${rawType}`,
            `可选值：${PAGE_TYPES.join("、")}`,
          );
        }
        const rawAsOf = optStr(args, "asOf", 40);
        const asOf = rawAsOf !== undefined ? normalizeIsoTimestamp(rawAsOf) : undefined;
        if (rawAsOf !== undefined && !asOf) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            "asOf 非合法 ISO 日期/时间",
            "使用如 2026-01-01 或 2026-01-01T00:00:00Z 的时点",
          );
        }
        const rawVersion = optStr(args, "version", 32);
        if (rawVersion !== undefined && !parseVersion(rawVersion)) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            "version 非合法数字版本",
            "使用 17、21.0 或 21.0.1 这类 1–4 段数字版本",
          );
        }
        const queryContext = sanitizeQueryContext({
          language: optStr(args, "language", 32),
          version: rawVersion,
          environment: optStr(args, "environment", 32),
        });
        const allPages = await rt.wiki.listPages();
        const pages = rawType ? allPages.filter((p) => p.type === rawType) : allPages;
        const pageById = new Map(pages.map((p) => [p.pageId, p]));
        const degradedReasons: string[] = [];
        let evidence: unknown[] = [];
        const evidenceMeta: Array<{ id: string; score: number }> = [];
        if (includeEvidence) {
          const ev = await rt.recall.searchEvidence(query, {
            topK: Math.min(3, topK),
            ...(kbIds ? { kbIds } : {}),
          });
          evidence = ev.dto.items;
          degradedReasons.push(...ev.dto.degradedReasons);
          for (const item of ev.dto.items) {
            evidenceMeta.push({ id: `${item.docId}#${item.chunkId}`, score: item.score });
          }
        }
        const wikiRes = await rt.recall.searchWiki(query, {
          topK,
          temporalOn: true,
          evidenceMeta,
          pages,
          ...(kbIds ? { kbIds } : {}),
          nowMs: rt.now().getTime(),
          ...(asOf ? { asOf } : {}),
          ...(Object.keys(queryContext).length > 0 ? { queryContext } : {}),
        });
        const items = wikiRes.items.map((it) => {
          const page = pageById.get(it.pageId);
          return {
            pageId: it.pageId,
            title: it.title,
            type: it.type,
            kbId: page ? pageKnowledgeBaseId(page) : undefined,
            summary: truncateSafe(it.summary || page?.body.slice(0, 200) || "", 240, "…"),
            score: it.score,
            links: page ? extractWikilinks(page.body).slice(0, 12) : [],
            sources: page ? page.sources.slice(0, 12) : [],
            ...(it.appliesTo ? { appliesTo: it.appliesTo } : {}),
            ...(it.applicabilityMismatch
              ? { applicabilityMismatch: true, applicabilityReasons: it.applicabilityReasons ?? [] }
              : {}),
          };
        });
        const truncated = wikiRes.total > topK;
        const lines = items.length
          ? items.map(
              (it, i) =>
                `${i + 1}. [[${it.pageId}]] ${it.title}（${PAGE_TYPE_LABELS[it.type as keyof typeof PAGE_TYPE_LABELS] ?? it.type}${it.kbId ? `·${it.kbId}` : ""}，score=${it.score.toFixed(3)}）— ${it.summary}${it.applicabilityMismatch ? `（适用性提示：${(it.applicabilityReasons ?? []).join("；")}）` : ""}`,
            )
          : ["未找到匹配的 Wiki 页面。"];
        const context = wikiRes.queryContext ?? queryContext;
        const text = `Wiki 命中 ${items.length} 个页面：\n${lines.join("\n")}`;
        return okEnvelope(
          text,
          {
            items,
            evidence,
            truncated,
            degradedReasons,
            ...(Object.keys(context).length > 0 ? { queryContext: context } : {}),
            ...(rawType ? { pageType: rawType } : {}),
            ...(asOf ? { asOf } : {}),
            ...(wikiRes.ineligiblePageIds?.length
              ? { ineligiblePageIds: wikiRes.ineligiblePageIds }
              : {}),
          },
          degradedReasons.length > 0,
        );
      }),
  );
}
