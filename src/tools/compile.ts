/**
 * awiki_compile：证据片段 → 结构化页面草稿 → 校验 → 提案 → 审批提交。
 * 职责：支持按 chunkIds 或摘要编译；校验失败记录 ErrorBook 并返回结构化错误。
 * 边界：不绕过审批；不自动写入未校验页面。
 * 失败模式：校验失败 AW_BAD_REQUEST；审批拒绝/待审 NOT_APPROVED。
 * 质量属性：FR-12、UP-02、REL-06。
 */
import { objectSchema } from "../contracts/tools";
import { DomainError, failEnvelope, okEnvelope } from "../contracts/errors";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optBool, optStr } from "./validate";
import { optToolKb } from "./kb";

const COMPILE_SCHEMA = objectSchema({
  docId: { type: "string", description: "证据文档 ID（≤128 字符，与 chunkIds 搭配）" },
  chunkIds: {
    type: "array",
    items: { type: "integer" },
    description: "用于生成页面的片段序号（0-based，最多 12 个）",
  },
  summary: { type: "string", description: "补充摘要或页面主题（≤4000 字符）" },
  targetPageId: {
    type: "string",
    description: "目标页面 ID（kebab-case，≤64 字符）；缺省按摘要生成",
  },
  useLlm: { type: "boolean", description: "是否请求宿主 LLM 增强（默认关闭，离线回退模板）" },
  kb: { type: "string", description: "目标知识库 ID（缺省保留现有归属，新页取 defaultWrite）" },
});

export function createCompileTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_compile",
    "把证据片段/摘要编译为带必需章节与来源引用的 Wiki 页面提案；校验通过后提交审批，失败会记入错误簿。",
    COMPILE_SCHEMA,
    (raw, exec) =>
      guarded(async () => {
        const args = raw === undefined ? {} : asObject(raw);
        const docId = optStr(args, "docId", 128);
        const chunkIdsRaw = args.chunkIds;
        let chunkIds: number[] | undefined;
        if (chunkIdsRaw !== undefined) {
          if (
            !Array.isArray(chunkIdsRaw) ||
            chunkIdsRaw.some((x) => typeof x !== "number" || !Number.isInteger(x) || x < 0)
          ) {
            throw new DomainError(
              "AW_BAD_REQUEST",
              "chunkIds 必须为非负整数数组",
              "从 awiki_search 返回的 chunkId 中选取",
            );
          }
          chunkIds = chunkIdsRaw.slice(0, 12) as number[];
        }
        const summary = optStr(args, "summary", 4000);
        const targetPageId = optStr(args, "targetPageId", 64);
        const useLlm = optBool(args, "useLlm", false);
        const kb = optToolKb(rt.config, optStr(args, "kb", 40));
        let degraded = false;
        if (useLlm && !rt.config.compilation.llm.enabled) degraded = true;

        let result;
        if (docId && chunkIds && chunkIds.length > 0) {
          result = await rt.compiler.compileFromChunks({
            docId,
            chunkIds,
            ...(summary ? { summary } : {}),
            ...(targetPageId ? { targetPageId } : {}),
            ...(useLlm ? { useLlm: true } : {}),
            ...(kb ? { kbId: kb } : {}),
            wikiIndex: { getChunk: (d, c) => rt.index.getChunk(d, c) },
          });
        } else {
          result = await rt.compiler.compile({
            ...(summary ? { summary } : {}),
            ...(targetPageId ? { targetPageId } : {}),
            ...(useLlm ? { useLlm: true } : {}),
            ...(kb ? { kbId: kb } : {}),
          });
        }
        if (result.degraded) degraded = true;
        const llmMeta = {
          ...(result.llmReason ? { llmReason: result.llmReason } : {}),
          ...(result.llmSuggestions && result.llmSuggestions.length > 0
            ? { llmSuggestions: result.llmSuggestions }
            : {}),
        };
        if (!result.ok || !result.proposal) {
          const first = result.validation.errors[0];
          const text = `编译校验失败（${result.validation.errors.length} 项）：${first ? `${first.errorType} ${first.detail}` : "未知原因"}；已记入错误簿。`;
          return failEnvelope(
            "AW_BAD_REQUEST",
            text,
            "根据 data.validation.errors 修正输入（补充来源/章节/有效链接）后重试",
            {
              validation: result.validation,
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
            ...llmMeta,
          },
          degraded,
        );
      }),
  );
}
