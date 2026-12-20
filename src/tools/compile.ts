/**
 * awiki_compile：证据片段/摘要 → 结构化页面草稿 → 校验 → 提案 → 审批提交。
 * 职责：校验输入与元数据、解析 docId/chunkIds/summary、调用编译器自动选页与 LLM 增强、提交审批。
 * 边界：不绕过审批；不自动写入未校验页面；单次最多 12 个片段，不静默截断超限输入。
 * 失败模式：非法输入/校验失败 AW_BAD_REQUEST；文档或片段缺失 AW_NOT_FOUND；审批拒绝/待审 NOT_APPROVED。
 * 质量属性：FR-12、FR-15、UP-02、REL-06。
 */
import { objectSchema } from "../contracts/tools";
import { DomainError, failEnvelope, okEnvelope } from "../contracts/errors";
import { PAGE_TYPES } from "../engines/compiler-validation";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optBool, optStr } from "./validate";
import { optToolKb } from "./kb";

const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

const COMPILE_SCHEMA = objectSchema({
  docId: {
    type: "string",
    description: "证据文档 ID（≤128 字符）；省略 chunkIds 时编译该文档前 12 个片段",
  },
  chunkIds: {
    type: "array",
    items: { type: "integer" },
    description: "用于生成页面的片段序号（0-based，最多 12 个；须与 docId 同时提供）",
  },
  summary: { type: "string", description: "补充摘要或页面主题（≤4000 字符）；可单独作为来源" },
  title: { type: "string", description: "页面标题（≤80 字符）；缺省取摘要首行/证据标题/首条要点" },
  type: {
    type: "string",
    enum: [...PAGE_TYPES],
    description: "页面类型；缺省有证据为 concept，仅摘要为 query",
  },
  aliases: {
    type: "array",
    items: { type: "string" },
    description: "页面别名（最多 20 项，每项 ≤80 字符）",
  },
  tags: {
    type: "array",
    items: { type: "string" },
    description: "页面标签（最多 20 项，每项 ≤80 字符）",
  },
  relatedPageIds: {
    type: "array",
    items: { type: "string" },
    description:
      "显式关联页面 ID（最多 5 项，必须存在于目标知识库且不能是目标页面自身；与同库自动选页合并，k≤5）",
  },
  targetPageId: {
    type: "string",
    description: "目标页面 ID（kebab-case，≤64 字符）；缺省按标题生成并做同库消歧",
  },
  useLlm: { type: "boolean", description: "是否请求宿主 LLM 增强（默认关闭，离线回退模板）" },
  kb: { type: "string", description: "目标知识库 ID（缺省保留现有归属，新页取 defaultWrite）" },
});

function optStringList(
  obj: Record<string, unknown>,
  key: string,
  maxItems: number,
  maxLen: number,
): string[] | undefined {
  const raw = obj[key];
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string")) {
    throw new DomainError("AW_BAD_REQUEST", `${key} 必须为字符串数组`, `传入字符串数组 ${key}`);
  }
  if (raw.length > maxItems) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      `${key} 最多 ${maxItems} 项`,
      `缩减 ${key} 到 ${maxItems} 项以内`,
    );
  }
  const out: string[] = [];
  for (const item of raw as string[]) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.length > maxLen) {
      throw new DomainError(
        "AW_BAD_REQUEST",
        `${key} 单项超过最大长度 ${maxLen}`,
        `缩短 ${key} 单项到 ${maxLen} 字符以内`,
      );
    }
    if (!out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}

export function createCompileTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_compile",
    "把证据片段/摘要编译为带必需章节与来源引用的 Wiki 页面提案（自动关联同库相关页 k≤5）；校验通过后提交审批，失败会记入错误簿。",
    COMPILE_SCHEMA,
    (raw, exec) =>
      guarded(async () => {
        const args = raw === undefined ? {} : asObject(raw);
        const docId = optStr(args, "docId", 128);
        const rawChunkIds = args.chunkIds;
        let chunkIds: number[] | undefined;
        if (rawChunkIds !== undefined && rawChunkIds !== null) {
          if (
            !Array.isArray(rawChunkIds) ||
            rawChunkIds.some((x) => typeof x !== "number" || !Number.isInteger(x) || x < 0)
          ) {
            throw new DomainError(
              "AW_BAD_REQUEST",
              "chunkIds 必须为非负整数数组",
              "从 awiki_search 返回的 chunkId 中选取",
            );
          }
          if (!docId) {
            throw new DomainError(
              "AW_BAD_REQUEST",
              "提供 chunkIds 时必须同时提供 docId",
              "补充 docId，或改用 summary 摘要编译",
            );
          }
          if (rawChunkIds.length > 12) {
            throw new DomainError(
              "AW_BAD_REQUEST",
              "chunkIds 单次最多 12 个",
              "减少证据片段或分多次编译",
            );
          }
          if (rawChunkIds.length === 0) {
            throw new DomainError(
              "AW_BAD_REQUEST",
              "chunkIds 提供时至少包含 1 个片段",
              "省略 chunkIds 自动取文档前 12 个片段，或提供 1–12 个片段序号",
            );
          }
          chunkIds = Array.from(new Set(rawChunkIds as number[]));
        }
        const summary = optStr(args, "summary", 4000);
        if (!docId && !summary) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            "awiki_compile 需要至少一个来源：docId、docId+chunkIds 或 summary",
            "提供 docId（可附 chunkIds）或 summary",
          );
        }
        if (docId && !chunkIds) {
          const chunks = await rt.index.listChunks(docId);
          if (chunks.length === 0) {
            throw new DomainError(
              "AW_NOT_FOUND",
              `未找到文档或其证据片段：${docId}`,
              "先调用 awiki_search 或 awiki_import 确认 docId",
            );
          }
          chunkIds = chunks.slice(0, 12).map((chunk) => chunk.chunkId);
        }
        const targetPageId = optStr(args, "targetPageId", 64);
        const title = optStr(args, "title", 80);
        const typeRaw = optStr(args, "type", 32);
        if (typeRaw !== undefined && !(PAGE_TYPES as readonly string[]).includes(typeRaw)) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            `未知页面类型：${typeRaw}`,
            `使用 ${PAGE_TYPES.join("/")} 之一`,
          );
        }
        const aliases = optStringList(args, "aliases", 20, 80);
        const tags = optStringList(args, "tags", 20, 80);
        const relatedPageIds = optStringList(args, "relatedPageIds", 5, 64);
        if (relatedPageIds?.some((id) => !PAGE_ID_RE.test(id))) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            "relatedPageIds 含非法页面 ID",
            "使用 kebab-case 页面 ID（≤64 字符）",
          );
        }
        const useLlm = optBool(args, "useLlm", false);
        const kb = optToolKb(rt.config, optStr(args, "kb", 40));
        let degraded = false;
        if (useLlm && !rt.config.compilation.llm.enabled) degraded = true;
        const common = {
          ...(summary ? { summary } : {}),
          ...(targetPageId ? { targetPageId } : {}),
          ...(title ? { title } : {}),
          ...(typeRaw ? { type: typeRaw as (typeof PAGE_TYPES)[number] } : {}),
          ...(aliases ? { aliases } : {}),
          ...(tags ? { tags } : {}),
          ...(relatedPageIds ? { relatedPageIds } : {}),
          ...(useLlm ? { useLlm: true } : {}),
          ...(kb ? { kbId: kb } : {}),
        };

        const result =
          docId && chunkIds && chunkIds.length > 0
            ? await rt.compiler.compileFromChunks({
                docId,
                chunkIds,
                ...common,
                wikiIndex: { getChunk: (d, c) => rt.index.getChunk(d, c) },
              })
            : await rt.compiler.compile(common);
        if (result.degraded) degraded = true;
        const llmMeta = {
          ...(result.llmReason ? { llmReason: result.llmReason } : {}),
          ...(result.llmSuggestions && result.llmSuggestions.length > 0
            ? { llmSuggestions: result.llmSuggestions }
            : {}),
        };
        const relatedMeta = { relatedPageIds: result.relatedPageIds ?? [] };
        if (!result.ok || !result.proposal) {
          const first = result.validation.errors[0];
          const text = `编译校验失败（${result.validation.errors.length} 项）：${first ? `${first.errorType} ${first.detail}` : "未知原因"}；已记入错误簿。`;
          return failEnvelope(
            "AW_BAD_REQUEST",
            text,
            "根据 data.validation.errors 修正输入（补充来源/章节/有效链接）后重试",
            {
              validation: result.validation,
              ...relatedMeta,
              ...llmMeta,
            },
            degraded,
          );
        }
        const proposal = result.proposal;
        const pub = await rt.publishProposal(proposal, exec);
        if (pub.status === "committed") {
          return okEnvelope(
            `已编译并写入页面 ${proposal.targetPageId}（提案 ${proposal.proposalId}）。`,
            {
              committed: true,
              proposalId: proposal.proposalId,
              pageId: proposal.targetPageId,
              kbId: proposal.kbId ?? proposal.patch.kbId,
              status: pub.status,
              sha256: pub.sha256,
              validation: result.validation,
              ...relatedMeta,
              ...llmMeta,
            },
            degraded,
          );
        }
        return failEnvelope(
          "NOT_APPROVED",
          pub.status === "denied"
            ? `编译提案 ${proposal.proposalId} 被审批拒绝，未写入 ${proposal.targetPageId}。`
            : `编译提案 ${proposal.proposalId} 已保存待审（${pub.status}），尚未写入 ${proposal.targetPageId}。`,
          pub.status === "denied"
            ? "调整页面内容后重新编译"
            : "在宿主审批界面通过该提案，或稍后重试提交",
          {
            committed: false,
            proposalId: proposal.proposalId,
            pageId: proposal.targetPageId,
            kbId: proposal.kbId ?? proposal.patch.kbId,
            status: pub.status,
            validation: result.validation,
            ...relatedMeta,
            ...llmMeta,
          },
          degraded,
        );
      }),
  );
}
