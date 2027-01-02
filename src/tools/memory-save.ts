/**
 * awiki_memory_save：把用户明确确认的记忆/决策记录为待审提案（chronicle 默认或已有页面追加）。
 * 职责：参数校验 → 构造 ProposalRecord → 保存 → 走审批提交（如宿主支持）。
 * 边界：绝不绕过审批直接写 Vault；新建通用页面须走 awiki_compile 带证据引用。
 * 失败模式：非法参数 AW_BAD_REQUEST；审批拒绝 NOT_APPROVED；宿主无审批通道保留 pending 并返回 NOT_APPROVED。
 * 质量属性：FR-14、SEC-04、REL-06。
 */
import { objectSchema } from "../contracts/tools";
import { DomainError, failEnvelope, okEnvelope } from "../contracts/errors";
import { proposalExpiresAt } from "../shared/proposal-ttl";
import { sha256Hex } from "../core/hash";
import { cleanKnowledgeText } from "../core/knowledge-clean";
import { redact } from "../core/redact";
import { localDateKey } from "../core/temporal";
import { sanitizeInlineText, sanitizeUntrusted, truncateSafe } from "../core/sanitize";
import type { PagePatch, ProposalRecord } from "../contracts/ports";
import {
  legacyDailyPageId,
  pageKnowledgeBaseId,
  qualifiedDailyPageId,
  resolveDailyPageTarget,
} from "../shared/knowledge-bases";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optStr, reqStr } from "./validate";
import { defaultWriteKb, optToolKb } from "./kb";

const MEMORY_SAVE_SCHEMA = objectSchema(
  {
    content: {
      type: "string",
      description: "要记住的结论/决策/事实（1-4000 字符，会作为提案等待审批）",
    },
    target: {
      type: "string",
      enum: ["chronicle", "page"],
      description: "目标：chronicle 追加当日编年史，或 page 追加到已有页面",
    },
    pageId: { type: "string", description: "target=page 时必填：已有页面的 pageId（≤64 字符）" },
    title: { type: "string", description: "可选展示标题（≤120 字符）" },
    kb: {
      type: "string",
      description: "目标知识库 ID（缺省使用 defaultWrite；旧编年史仅在同库时续写）",
    },
  },
  ["content"],
);

const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

export function createMemorySaveTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_memory_save",
    "把用户确认的决策/事实保存为 Wiki 提案：默认追加到当日编年史（按知识库隔离，general 保持 daily-YYYY-MM-DD），或追加到指定已有页面；必须经审批才会提交。",
    MEMORY_SAVE_SCHEMA,
    (raw, exec) =>
      guarded(async () => {
        const args = asObject(raw);
        // 入库前统一清洗：脱敏 → 不可信边界净化 → 归一化/去控制字符/去重复行。
        const content = cleanKnowledgeText(
          redact(sanitizeUntrusted(reqStr(args, "content", 1, 4000))),
        ).text;
        if (!content) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            "content 清洗后为空",
            "填写包含有效事实或决策的内容后重试",
          );
        }
        const targetRaw = optStr(args, "target", 16) ?? "chronicle";
        if (targetRaw !== "chronicle" && targetRaw !== "page") {
          throw new DomainError(
            "AW_BAD_REQUEST",
            "target 只能为 chronicle 或 page",
            "改用默认 chronicle 或指定 page",
          );
        }
        const target = targetRaw;
        const kb = optToolKb(rt.config, optStr(args, "kb", 40));
        const now = rt.now();
        const nowIso = now.toISOString();
        const expiresIso = proposalExpiresAt(now, rt.config?.governance?.proposalRetentionDays);

        let targetPageId: string;
        let existingRecord: Awaited<ReturnType<typeof rt.wiki.getPage>>;
        let patch: PagePatch;
        let kind: ProposalRecord["kind"];
        let targetKb: string;

        if (target === "chronicle") {
          const date = localDateKey(now);
          targetKb = kb ?? defaultWriteKb(rt.config);
          const legacyId = legacyDailyPageId(date);
          const legacyRecord = await rt.wiki.getPage(legacyId);
          const qualifiedId = qualifiedDailyPageId(targetKb, date);
          const qualifiedRecord =
            qualifiedId === legacyId ? legacyRecord : await rt.wiki.getPage(qualifiedId);
          const resolution = resolveDailyPageTarget({
            kbId: targetKb,
            date,
            qualifiedExists: Boolean(qualifiedRecord),
            legacy: legacyRecord ?? null,
          });
          targetPageId = resolution.pageId;
          existingRecord = targetPageId === qualifiedId ? qualifiedRecord : legacyRecord;
          if (existingRecord?.archived === true) {
            throw new DomainError(
              "AW_BAD_REQUEST",
              `当日编年史页面 ${targetPageId} 已归档，不能继续追加`,
              "先用 awiki_lifecycle action=restore 恢复该页面，或换用 target=page",
            );
          }
          const summary = truncateSafe(content.replace(/\s+/g, " "), 160, "…");
          const entryTitle =
            sanitizeInlineText(optStr(args, "title", 120) ?? "Memory Save", 80) || "Memory Save";
          const existingTitle = existingRecord ? sanitizeInlineText(existingRecord.title, 160) : "";
          patch = {
            operation: existingRecord ? "append" : "create",
            kbId: targetKb,
            title: existingTitle || `Daily ${date}`,
            type: "daily",
            aliases: existingRecord?.aliases ?? [],
            tags: existingRecord?.tags ?? [],
            summary: existingRecord?.summary ?? summary,
            body: `## ${entryTitle}\n\n${content}`,
            sources: [],
          };
          kind = "chronicle";
        } else {
          const pageId = optStr(args, "pageId", 64);
          if (!pageId)
            throw new DomainError(
              "AW_BAD_REQUEST",
              "target=page 时必须提供 pageId",
              "提供已存在的 pageId 或改用 target=chronicle",
            );
          if (!PAGE_ID_RE.test(pageId))
            throw new DomainError(
              "AW_BAD_REQUEST",
              `pageId 非法：${pageId}`,
              "使用 kebab-case 页面 ID",
            );
          targetPageId = pageId;
          existingRecord = await rt.wiki.getPage(pageId);
          if (!existingRecord) {
            throw new DomainError(
              "AW_BAD_REQUEST",
              `页面不存在：${pageId}`,
              "先用 awiki_compile 创建页面，或改用 target=chronicle",
            );
          }
          if (existingRecord.archived === true) {
            throw new DomainError(
              "AW_BAD_REQUEST",
              `页面 ${pageId} 已归档，不能追加内容`,
              "先用 awiki_lifecycle action=restore 恢复页面，再重试保存",
            );
          }
          targetKb = kb ?? pageKnowledgeBaseId(existingRecord);
          const explicitTitle = optStr(args, "title", 120);
          const nextTitle = explicitTitle
            ? sanitizeInlineText(explicitTitle, 120) || existingRecord.title
            : existingRecord.title;
          patch = {
            operation: "update",
            ...(kb ? { kbId: kb } : {}),
            title: nextTitle,
            type: existingRecord.type,
            aliases: existingRecord.aliases,
            tags: existingRecord.tags,
            summary: existingRecord.summary,
            body: `${existingRecord.body.replace(/\n*$/, "")}\n\n${content}\n`,
            sources: existingRecord.sources,
          };
          kind = "page";
        }

        const proposalId = `p-${sha256Hex(`${targetPageId}|${targetKb}|${content}|${nowIso}`).slice(0, 16)}`;
        const proposal: ProposalRecord = {
          proposalId,
          kind,
          targetPageId,
          kbId: targetKb,
          baseSha256: existingRecord?.sha256 ?? null,
          patch,
          sources: existingRecord?.sources ?? [],
          summary: truncateSafe(content.replace(/\s+/g, " "), 120, "…"),
          origin: "memory_save",
          originRef: `memory_save:${sha256Hex(`${targetPageId}|${targetKb}|${content}`).slice(0, 16)}`,
          status: "pending",
          createdAt: nowIso,
          expiresAt: expiresIso,
        };
        const prior = await rt.proposals.findByOriginRef(proposal.originRef);
        if (prior && (prior.status === "pending" || prior.status === "committed")) {
          if (prior.status === "committed") {
            return okEnvelope(
              `相同内容已提交并写入 ${prior.targetPageId}（提案 ${prior.proposalId}）。`,
              {
                committed: true,
                proposalId: prior.proposalId,
                pageId: prior.targetPageId,
                kbId: prior.kbId ?? prior.patch.kbId,
                status: prior.status,
                deduplicated: true,
              },
            );
          }
          return failEnvelope(
            "NOT_APPROVED",
            `相同内容已有待审提案 ${prior.proposalId}，未重复创建。`,
            "在宿主审批界面通过该提案，或修改内容后重试",
            {
              proposalId: prior.proposalId,
              pageId: prior.targetPageId,
              kbId: prior.kbId ?? prior.patch.kbId,
              status: prior.status,
              deduplicated: true,
            },
          );
        }
        await rt.proposals.save(proposal);
        const pub = await rt.publishProposal(proposal, exec);
        if (pub.status === "committed") {
          return okEnvelope(`已提交并写入 ${targetPageId}（提案 ${proposalId}）。`, {
            committed: true,
            proposalId,
            pageId: targetPageId,
            kbId: targetKb,
            status: pub.status,
            sha256: pub.sha256,
          });
        }
        return failEnvelope(
          "NOT_APPROVED",
          pub.status === "denied"
            ? `提案 ${proposalId} 已被审批拒绝，未写入 ${targetPageId}。`
            : `提案 ${proposalId} 已保存为待审（${pub.status}），尚未写入 ${targetPageId}。`,
          pub.status === "denied"
            ? "修改内容后重新提交或与审批人确认"
            : "在宿主审批界面通过该提案，或稍后重试提交",
          { proposalId, pageId: targetPageId, kbId: targetKb, status: pub.status },
        );
      }),
  );
}
