/**
 * awiki_feedback：记录用户对检索/编译结果的纠偏反馈（只存哈希，不存原文）。
 * 职责：校验 kind/targetId/note → GovernanceEngine 记录 → 返回 noteHash。
 * 边界：不直接修改页面；反馈进入事件与内存记录。
 * 失败模式：非法参数 AW_BAD_REQUEST。
 * 质量属性：FR-15、SEC-03、OBS-05。
 */
import { objectSchema } from "../contracts/tools";
import { DomainError, okEnvelope } from "../contracts/errors";
import { FEEDBACK_KINDS, type FeedbackKind } from "../engines/governance";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optStr, reqStr } from "./validate";

const FEEDBACK_SCHEMA = objectSchema(
  {
    kind: {
      type: "string",
      enum: [...FEEDBACK_KINDS],
      description: "反馈类型：wrong/missing/stale/misjudged",
    },
    targetId: {
      type: "string",
      description: "目标 ID：traceId、docId#chunkId 或 pageId（1-200 字符）",
    },
    note: { type: "string", description: "可选说明（≤500 字符）；只保存哈希，不存原文" },
  },
  ["kind", "targetId"],
);

export function createFeedbackTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_feedback",
    "记录对检索/页面结果的反馈（wrong/missing/stale/misjudged）；说明仅保存哈希，用于后续纠偏与观测。",
    FEEDBACK_SCHEMA,
    (raw) =>
      guarded(async () => {
        const args = asObject(raw);
        const kind = reqStr(args, "kind", 1, 32);
        if (!(FEEDBACK_KINDS as readonly string[]).includes(kind)) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            `kind 非法：${kind}`,
            `使用 ${FEEDBACK_KINDS.join("/")}`,
          );
        }
        const targetId = reqStr(args, "targetId", 1, 200);
        const note = optStr(args, "note", 500) ?? "";
        const rec = rt.governance.recordFeedback(kind as FeedbackKind, targetId, note);
        return okEnvelope(
          `已记录反馈：${rec.kind} → ${rec.targetId}（noteHash=${rec.noteHash}）。`,
          {
            recorded: true,
            kind: rec.kind,
            targetId: rec.targetId,
            noteHash: rec.noteHash,
            createdAt: rec.createdAt,
          },
        );
      }),
  );
}
