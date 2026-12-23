/**
 * awiki_search：证据平面只读检索。
 * 职责：参数兜底 → RecallEngine.searchEvidence → 紧凑文本 + DTO。
 * 边界：只读；不注入；向量不可用以 degraded=true 显式标注。
 * 失败模式：非法参数 AW_BAD_REQUEST；索引不可用 AW_STORE_UNAVAILABLE。
 * 质量属性：FR-09、REL-05、OBS-02。
 */
import { SEARCH_SCHEMA } from "../contracts/tools";
import { DomainError, okEnvelope } from "../contracts/errors";
import { sanitizeUntrusted, truncateSafe } from "../core/sanitize";
import {
  DOCUMENT_SOURCE_TYPES,
  describeDocumentSource,
  isDocumentSourceType,
} from "../shared/document-source";
import type { DocumentSourceType } from "../contracts/ports";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optInt, optStr, reqStr } from "./validate";
import { optToolKb } from "./kb";

export function createSearchTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_search",
    "在已导入证据库中做关键词/混合检索；返回带 docId#chunkId 与偏移的片段，用于引用与后续 awiki_read/compile。",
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
        const text = lines.length ? `${head}\n${lines.join("\n")}` : head;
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
          },
          res.degraded,
        );
      }),
  );
}
