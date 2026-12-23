/**
 * awiki_read：按 docId/chunkId/offset/length 读取证据原文窗口。
 * 职责：chunk 内精确窗口或文档级近似窗口；返回偏移与截断标记。
 * 边界：只读；上限 2400 字符；越界/不存在返回 AW_NOT_FOUND。
 * 失败模式：非法参数 AW_BAD_REQUEST；文档缺失 AW_NOT_FOUND。
 * 质量属性：FR-10、REL-05、SEC-06。
 */
import { READ_SCHEMA } from "../contracts/tools";
import { DEFAULT_READ_CHARS, MAX_READ_CHARS } from "../contracts/constants";
import { DomainError, okEnvelope } from "../contracts/errors";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optInt, reqStr } from "./validate";

export function createReadTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_read",
    `读取已导入文档的片段正文；可指定 chunkId 在块内偏移读取，默认 ${DEFAULT_READ_CHARS} 字符（上限 ${MAX_READ_CHARS}）。`,
    READ_SCHEMA,
    (raw) =>
      guarded(async () => {
        const args = asObject(raw);
        const docId = reqStr(args, "docId", 1, 128);
        const chunkId = optInt(args, "chunkId", 0, 1_000_000, undefined);
        const offset = optInt(args, "offset", 0, 10_000_000, 0) ?? 0;
        const length =
          optInt(args, "length", 1, MAX_READ_CHARS, DEFAULT_READ_CHARS) ?? DEFAULT_READ_CHARS;
        const doc = await rt.index.getDocument(docId);
        if (!doc)
          throw new DomainError(
            "AW_NOT_FOUND",
            `文档不存在：${docId}`,
            "先 awiki_search 或 awiki_status 确认 docId",
          );
        let base: number;
        let content: string;
        let headingPath: string;
        let totalLength: number;
        if (chunkId !== undefined) {
          const chunk = await rt.index.getChunk(docId, chunkId);
          if (!chunk)
            throw new DomainError(
              "AW_NOT_FOUND",
              `片段不存在：${docId}#${chunkId}`,
              "先 awiki_search 确认 chunkId",
            );
          if (offset >= chunk.content.length && offset > 0) {
            throw new DomainError(
              "AW_NOT_FOUND",
              `偏移超出块长度：${offset} >= ${chunk.content.length}`,
              "减小 offset 或读取下一块",
            );
          }
          base = chunk.start + offset;
          content = chunk.content.slice(offset, offset + length);
          headingPath = chunk.headingPath;
          totalLength = chunk.content.length;
        } else {
          const chunks = await rt.index.listChunks(docId);
          if (chunks.length === 0)
            throw new DomainError("AW_NOT_FOUND", `文档无片段：${docId}`, "重新导入该文档");
          const joined = chunks.map((c) => c.content).join("\n");
          if (offset >= joined.length && offset > 0) {
            throw new DomainError(
              "AW_NOT_FOUND",
              `偏移超出文档长度：${offset} >= ${joined.length}`,
              "减小 offset",
            );
          }
          base = (chunks[0]?.start ?? 0) + offset;
          content = joined.slice(offset, offset + length);
          headingPath = chunks[0]?.headingPath ?? "";
          totalLength = joined.length;
        }
        const end = base + content.length;
        const truncated = content.length === length && offset + length < totalLength;
        const data = {
          docId,
          chunkId: chunkId ?? 0,
          headingPath,
          content,
          offset: base,
          length: content.length,
          truncated,
          ...(truncated ? { nextOffset: offset + content.length } : {}),
          range: { start: base, end },
        };
        const text = `[kb:${docId}#${chunkId ?? 0}] ${headingPath || "正文"} (偏移 ${base}..${end}${truncated ? "，已截断" : ""})\n${content}`;
        return okEnvelope(text, data);
      }),
  );
}
