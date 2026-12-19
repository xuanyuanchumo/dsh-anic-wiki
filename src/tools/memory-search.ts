/**
 * awiki_memory_search：Wiki 页面检索（关键词/图扩散/时间可选）+ 可选证据补充。
 * 职责：返回页面 ID、标题、类型、摘要、分数、链接与来源；只读。
 * 边界：不自动创建页面；不返回整页正文（正文用 awiki_read 或证据工具）。
 * 失败模式：非法参数 AW_BAD_REQUEST；查询为空词项时返回空集而非错误。
 * 质量属性：FR-13、REL-05。
 */
import { objectSchema } from "../contracts/tools";
import { okEnvelope } from "../contracts/errors";
import { buildCorpusStats, keywordScore } from "../core/page-score";
import { extractWikilinks } from "../core/graph";
import { normalizeQuery, queryTerms } from "../core/tokenize";
import { truncateSafe } from "../core/sanitize";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optBool, optInt, reqStr } from "./validate";

const MEMORY_SEARCH_SCHEMA = objectSchema(
  {
    query: { type: "string", description: "查询关键词或问题（1-500 字符）" },
    topK: { type: "integer", description: "返回页面上限（1-10，默认 3）" },
    includeEvidence: { type: "boolean", description: "是否附带证据片段，默认 true" },
  },
  ["query"],
);

export function createMemorySearchTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_memory_search",
    "检索已编译 Wiki 页面（按标题/别名/标签/摘要/正文打分），可附带证据片段；只读。",
    MEMORY_SEARCH_SCHEMA,
    (raw) =>
      guarded(async () => {
        const args = asObject(raw);
        const query = reqStr(args, "query", 1, 500);
        const topK = optInt(args, "topK", 1, 10, 3) ?? 3;
        const includeEvidence = optBool(args, "includeEvidence", true);
        const terms = queryTerms(normalizeQuery(query).normalized);
        const pages = await rt.wiki.listPages();
        const items: Array<{
          pageId: string;
          title: string;
          type: string;
          summary: string;
          score: number;
          links: string[];
          sources: string[];
        }> = [];
        let truncated = false;
        if (terms.length > 0 && pages.length > 0) {
          const fields = pages.map((p) => ({
            pageId: p.pageId,
            title: p.title,
            aliases: p.aliases,
            tags: p.tags,
            summary: p.summary,
            body: p.body,
          }));
          const stats = buildCorpusStats(fields, terms);
          const scored = pages
            .map((p) => ({
              p,
              score: keywordScore(
                {
                  pageId: p.pageId,
                  title: p.title,
                  aliases: p.aliases,
                  tags: p.tags,
                  summary: p.summary,
                  body: p.body,
                },
                terms,
                stats,
              ),
            }))
            .filter((x) => x.score > 0)
            .sort((a, b) => b.score - a.score || a.p.pageId.localeCompare(b.p.pageId));
          truncated = scored.length > topK;
          for (const { p, score } of scored.slice(0, topK)) {
            items.push({
              pageId: p.pageId,
              title: p.title,
              type: p.type,
              summary: truncateSafe(p.summary || p.body.slice(0, 200), 240, "…"),
              score,
              links: extractWikilinks(p.body).slice(0, 12),
              sources: p.sources.slice(0, 12),
            });
          }
        }
        const degradedReasons: string[] = [];
        let evidence: unknown[] = [];
        if (includeEvidence) {
          const ev = await rt.recall.searchEvidence(query, { topK: Math.min(3, topK) });
          evidence = ev.dto.items;
          degradedReasons.push(...ev.dto.degradedReasons);
        }
        const lines = items.length
          ? items.map(
              (it, i) =>
                `${i + 1}. [[${it.pageId}]] ${it.title}（${it.type}，score=${it.score.toFixed(3)}）— ${it.summary}`,
            )
          : ["未找到匹配的 Wiki 页面。"];
        const text = `Wiki 命中 ${items.length} 个页面：\n${lines.join("\n")}`;
        return okEnvelope(
          text,
          { items, evidence, truncated, degradedReasons },
          degradedReasons.length > 0,
        );
      }),
  );
}
