/**
 * awiki_lifecycle：知识页面生命周期管理（归档/恢复/编辑），全部经提案审批与乐观锁提交。
 * 职责：校验 action/pageId/字段 → 基于现有页面构造全量 update patch → 保存并走宿主审批。
 * 边界：绝不绕过审批直接写 Vault；不删除页面文件（归档=软删除，可恢复）；update 不改 kbId。
 * 失败模式：非法参数 AW_BAD_REQUEST；已归档页面拒绝 update；审批拒绝 NOT_APPROVED 保留 pending。
 * 质量属性：FR-88、SEC-04、REL-06、MNT-01。
 */
import { objectSchema } from "../contracts/tools";
import { MAX_PAGE_BYTES } from "../contracts/constants";
import { DomainError, failEnvelope, okEnvelope } from "../contracts/errors";
import { proposalExpiresAt } from "../shared/proposal-ttl";
import { sha256Hex } from "../core/hash";
import { cleanKnowledgeText } from "../core/knowledge-clean";
import { redact } from "../core/redact";
import { sanitizeInlineText, sanitizeUntrusted, truncateSafe } from "../core/sanitize";
import type { PagePatch, PageRecord, ProposalRecord } from "../contracts/ports";
import { pageKnowledgeBaseId } from "../shared/knowledge-bases";
import { isPageType, PAGE_TYPES } from "../shared/page-types";
import { cleanLabels } from "../engines/compiler-types";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optStr, reqStr } from "./validate";

const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
const CONTENT_MAX_CHARS = 64_000;

export const LIFECYCLE_SCHEMA = objectSchema(
  {
    action: {
      type: "string",
      enum: ["archive", "restore", "update"],
      description:
        "archive 归档（软删除：不参与检索/召回/质量统计，可恢复）；restore 恢复；update 更新元数据或正文",
    },
    pageId: { type: "string", description: "目标页面 pageId（≤64 字符，kebab-case）" },
    title: { type: "string", description: "update 可选：新标题（≤120 字符）" },
    summary: { type: "string", description: "update 可选：新摘要（≤300 字符）" },
    type: { type: "string", enum: [...PAGE_TYPES], description: "update 可选：新页面类型" },
    tags: {
      type: "array",
      items: { type: "string" },
      description: "update 可选：新标签列表（≤20 个，每个 ≤80 字符；空数组表示清空）",
    },
    aliases: {
      type: "array",
      items: { type: "string" },
      description: "update 可选：新别名列表（≤20 个，每个 ≤80 字符；空数组表示清空）",
    },
    content: {
      type: "string",
      description: `update 可选：替换正文内容（≤${CONTENT_MAX_CHARS} 字符；未提供则保留原正文）`,
    },
  },
  ["action", "pageId"],
);

function labelList(raw: unknown, key: string): string[] {
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string")) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      `${key} 必须为字符串数组`,
      `传入 ${key} 的字符串数组，如 ["a","b"]`,
    );
  }
  return cleanLabels(raw as string[], 20);
}

function basePatch(existing: PageRecord, kbId: string): PagePatch {
  return {
    operation: "update",
    kbId,
    title: existing.title,
    type: existing.type,
    aliases: [...existing.aliases],
    tags: [...existing.tags],
    summary: existing.summary,
    body: existing.body,
    sources: [...existing.sources],
    ...(existing.appliesTo ? { appliesTo: existing.appliesTo } : {}),
    ...(existing.validFrom ? { validFrom: existing.validFrom } : {}),
    ...(existing.validUntil ? { validUntil: existing.validUntil } : {}),
    ...(existing.supersededBy ? { supersededBy: existing.supersededBy } : {}),
  };
}

function summarize(content: string, max: number): string {
  return truncateSafe(content.replace(/\s+/g, " "), max, "…");
}

export function createLifecycleTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_lifecycle",
    "管理知识页面生命周期：action=archive 归档（软删除，可恢复，不参与检索/召回/质量统计）、restore 恢复、update 更新标题/摘要/类型/标签/别名/正文；全部经提案审批与乐观锁提交。",
    LIFECYCLE_SCHEMA,
    (raw, exec) =>
      guarded(async () => {
        const args = asObject(raw);
        const action = reqStr(args, "action", 1, 16);
        if (action !== "archive" && action !== "restore" && action !== "update") {
          throw new DomainError(
            "AW_BAD_REQUEST",
            "action 只能为 archive、restore 或 update",
            "改用合法 action 后重试",
          );
        }
        const pageId = reqStr(args, "pageId", 1, 64);
        if (!PAGE_ID_RE.test(pageId)) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            `pageId 非法：${pageId}`,
            "使用 kebab-case 页面 ID",
          );
        }
        const existing = await rt.wiki.getPage(pageId);
        if (!existing) {
          throw new DomainError(
            "AW_NOT_FOUND",
            `页面不存在：${pageId}`,
            "先用 awiki_memory_search 或 awiki_status 确认页面 ID",
          );
        }
        const kbId = pageKnowledgeBaseId(existing);
        const now = rt.now();
        const nowIso = now.toISOString();
        const patch = basePatch(existing, kbId);

        if (action === "archive") {
          if (existing.archived === true) {
            return okEnvelope(`页面 ${pageId} 已处于归档状态，无需重复归档。`, {
              committed: true,
              pageId,
              kbId,
              action,
              archived: true,
              status: "noop",
              deduplicated: true,
            });
          }
          patch.archived = true;
        } else if (action === "restore") {
          if (existing.archived !== true) {
            return okEnvelope(`页面 ${pageId} 未处于归档状态，无需恢复。`, {
              committed: true,
              pageId,
              kbId,
              action,
              archived: false,
              status: "noop",
              deduplicated: true,
            });
          }
          patch.archived = false;
        } else {
          if (existing.archived === true) {
            throw new DomainError(
              "AW_BAD_REQUEST",
              `页面 ${pageId} 已归档，不能更新`,
              "先用 awiki_lifecycle action=restore 恢复页面，再更新",
            );
          }
          let changed = false;
          const titleRaw = optStr(args, "title", 200);
          if (titleRaw !== undefined) {
            const title = sanitizeInlineText(titleRaw, 120);
            if (!title) {
              throw new DomainError("AW_BAD_REQUEST", "title 清洗后为空", "提供包含有效文字的标题");
            }
            patch.title = title;
            changed = true;
          }
          const summaryRaw = optStr(args, "summary", 2000);
          if (summaryRaw !== undefined) {
            const summary = summarize(
              cleanKnowledgeText(redact(sanitizeUntrusted(summaryRaw))).text,
              300,
            );
            patch.summary = summary || summarize(cleanKnowledgeText(patch.body).text, 300);
            changed = true;
          }
          const typeRaw = optStr(args, "type", 32);
          if (typeRaw !== undefined) {
            if (!isPageType(typeRaw)) {
              throw new DomainError(
                "AW_BAD_REQUEST",
                `未知页面类型 ${typeRaw}`,
                `type 只能为 ${PAGE_TYPES.join("/")}`,
              );
            }
            patch.type = typeRaw;
            changed = true;
          }
          if (args.tags !== undefined) {
            patch.tags = labelList(args.tags, "tags");
            changed = true;
          }
          if (args.aliases !== undefined) {
            patch.aliases = labelList(args.aliases, "aliases");
            changed = true;
          }
          const contentRaw = optStr(args, "content", CONTENT_MAX_CHARS);
          if (contentRaw !== undefined) {
            const cleaned = cleanKnowledgeText(redact(sanitizeUntrusted(contentRaw))).text;
            if (!cleaned) {
              throw new DomainError(
                "AW_BAD_REQUEST",
                "content 清洗后为空",
                "提供包含有效正文的内容，或省略 content 保留原正文",
              );
            }
            if (Buffer.byteLength(cleaned, "utf8") > MAX_PAGE_BYTES - 2048) {
              throw new DomainError(
                "AW_BAD_REQUEST",
                `content 超过页面体积上限（${MAX_PAGE_BYTES} 字节内需保留元数据空间）`,
                "精简正文后重试",
              );
            }
            patch.body = cleaned;
            changed = true;
          }
          if (!changed) {
            throw new DomainError(
              "AW_BAD_REQUEST",
              "update 未提供任何可更新字段",
              "至少提供 title/summary/type/tags/aliases/content 之一",
            );
          }
        }

        const digest = sha256Hex(
          `${action}|${pageId}|${existing.sha256}|${JSON.stringify(patch)}`,
        ).slice(0, 16);
        const proposalId = `p-${sha256Hex(`${digest}|${nowIso}`).slice(0, 16)}`;
        const summaryText = summarize(
          action === "archive"
            ? `归档页面：${patch.title}`
            : action === "restore"
              ? `恢复页面：${patch.title}`
              : `更新页面：${patch.title}`,
          120,
        );
        const proposal: ProposalRecord = {
          proposalId,
          kind: "page",
          targetPageId: pageId,
          kbId,
          baseSha256: existing.sha256,
          patch,
          sources: [...existing.sources],
          summary: summaryText,
          origin: "lifecycle",
          originRef: `lifecycle:${action}:${pageId}:${digest}`,
          status: "pending",
          createdAt: nowIso,
          expiresAt: proposalExpiresAt(now, rt.config?.governance?.proposalRetentionDays),
        };
        const prior = await rt.proposals.findByOriginRef(proposal.originRef);
        if (prior && (prior.status === "pending" || prior.status === "committed")) {
          if (prior.status === "committed") {
            return okEnvelope(
              `相同变更已提交并写入 ${prior.targetPageId}（提案 ${prior.proposalId}）。`,
              {
                committed: true,
                proposalId: prior.proposalId,
                pageId: prior.targetPageId,
                kbId,
                action,
                status: prior.status,
                deduplicated: true,
              },
            );
          }
          return failEnvelope(
            "NOT_APPROVED",
            `相同变更已有待审提案 ${prior.proposalId}，未重复创建。`,
            "在宿主审批界面通过该提案，或修改内容后重试",
            {
              proposalId: prior.proposalId,
              pageId,
              kbId,
              action,
              status: prior.status,
              deduplicated: true,
            },
          );
        }
        await rt.proposals.save(proposal);
        const pub = await rt.publishProposal(proposal, exec);
        if (pub.status === "committed") {
          const archiveNote =
            action === "archive"
              ? "；归档后不参与检索、召回与质量统计，可用 awiki_lifecycle action=restore 恢复"
              : action === "restore"
                ? existing.supersededBy
                  ? `；注意页面仍被 ${existing.supersededBy} 取代，需先解除取代关系才会重新参与检索`
                  : "，重新参与检索、召回与质量统计"
                : "";
          const verb = action === "archive" ? "归档" : action === "restore" ? "恢复" : "更新";
          return okEnvelope(`已提交并${verb}页面 ${pageId}（提案 ${proposalId}）${archiveNote}。`, {
            committed: true,
            proposalId,
            pageId,
            kbId,
            action,
            archived: action === "archive" ? true : action === "restore" ? false : undefined,
            status: pub.status,
            sha256: pub.sha256,
          });
        }
        const verb = action === "archive" ? "归档" : action === "restore" ? "恢复" : "更新";
        return failEnvelope(
          "NOT_APPROVED",
          pub.status === "denied"
            ? `提案 ${proposalId} 已被审批拒绝，未${verb}页面 ${pageId}。`
            : `提案 ${proposalId} 已保存为待审（${pub.status}），尚未${verb}页面 ${pageId}。`,
          pub.status === "denied"
            ? "调整变更内容后重新提交或与审批人确认"
            : "在宿主审批界面通过该提案，或稍后重试提交",
          { proposalId, pageId, kbId, action, status: pub.status },
        );
      }),
  );
}
