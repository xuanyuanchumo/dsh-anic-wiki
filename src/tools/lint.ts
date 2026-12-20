/**
 * awiki_lint：Vault 健康检查与可选低风险自动修复提案。
 * 职责：调用 lintVault 枚举缺章/悬空链接/格式非法/索引不一致/过期来源；fix=true 时仅补缺失必需章节。
 * 边界：不删除页面；不自动写入，仅生成 repair 提案并走审批。
 * 失败模式：无修复项时返回 fixed=false；审批失败按 NOT_APPROVED 返回。
 * 质量属性：FR-17、REL-06、MNT-04。
 */
import { objectSchema } from "../contracts/tools";
import { okEnvelope } from "../contracts/errors";
import { sha256Hex } from "../core/hash";
import { lintVault } from "../engines/lint";
import type { WorkspaceBaselineProbe } from "../engines/health";
import { PROPOSAL_TTL_DAYS } from "../contracts/constants";
import type { ProposalRecord } from "../contracts/ports";
import { makeTool, type ToolRuntime } from "./types";
import { asObject, guarded, optBool, optStr } from "./validate";

const LINT_SCHEMA = objectSchema({
  fix: { type: "boolean", description: "是否生成低风险修复提案（默认 false）" },
  pageId: { type: "string", description: "仅检查指定页面（≤64 字符）" },
});

const REQUIRED_SECTIONS = ["## Key Facts", "## Related Pages", "## Related Sources"] as const;

export function createLintTool(rt: ToolRuntime) {
  return makeTool(
    "awiki_lint",
    "检查 Wiki Vault 的结构完整性与来源一致性（缺章、悬空链接、非法引用、索引不一致、过期来源）；可选生成修复提案。",
    LINT_SCHEMA,
    (raw, exec) =>
      guarded(async () => {
        const args = raw === undefined ? {} : asObject(raw);
        const fix = optBool(args, "fix", false);
        const pageId = optStr(args, "pageId", 64);
        let workspaceBaseline: WorkspaceBaselineProbe | undefined;
        try {
          const baseline = await rt.importer.peekWorkspaceBaseline();
          if (baseline) {
            const indexed = await rt.index.getDocument(baseline.docId).catch(() => undefined);
            const indexedHash = indexed?.sourceMeta?.workspaceHash;
            workspaceBaseline = {
              docId: baseline.docId,
              ...(baseline.sourceMeta.workspaceName
                ? { workspaceName: baseline.sourceMeta.workspaceName }
                : {}),
              currentWorkspaceHash: baseline.workspaceHash,
              ...(typeof indexedHash === "string" ? { indexedWorkspaceHash: indexedHash } : {}),
            };
          }
        } catch {
          /* 基线探测属巡检增强，失败不阻断 lint */
        }
        const full = await lintVault({
          wiki: rt.wiki,
          index: rt.index,
          errorBook: rt.errorBook,
          now: rt.now,
          ...(workspaceBaseline ? { workspaceBaseline } : {}),
        });
        const issues = pageId ? full.issues.filter((i) => i.pageId === pageId) : full.issues;
        const report = {
          ...full,
          ok: issues.length === 0,
          issues,
          pages: pageId ? ((await rt.wiki.getPage(pageId)) ? 1 : 0) : full.pages,
        };
        const lines = issues.length
          ? issues
              .slice(0, 20)
              .map((i) => `- ${i.errorType} [${i.pageId}] ${i.detail} (${i.errorId})`)
          : ["- 无问题"];
        let fixInfo: { proposalId?: string; status?: string; pageId?: string } | undefined;
        if (fix && issues.length > 0) {
          const candidate = issues.find(
            (i) => i.errorType === "incomplete_page" && i.detail.startsWith("缺少必需章节"),
          );
          const target = candidate?.pageId ? await rt.wiki.getPage(candidate.pageId) : undefined;
          if (target) {
            const missing = REQUIRED_SECTIONS.filter((s) => !target.body.includes(s));
            const now = rt.now();
            const nowIso = now.toISOString();
            const body = [target.body.replace(/\n*$/, "")];
            for (const section of missing) {
              body.push("", section, "- （待补充）");
            }
            const proposal: ProposalRecord = {
              proposalId: `p-${sha256Hex(`lint|${target.pageId}|${nowIso}`).slice(0, 16)}`,
              kind: "repair",
              targetPageId: target.pageId,
              baseSha256: target.sha256,
              patch: {
                operation: "update",
                title: target.title,
                type: target.type,
                aliases: target.aliases,
                tags: target.tags,
                summary: target.summary,
                body: `${body.join("\n")}\n`,
                sources: target.sources,
              },
              sources: target.sources,
              summary: `补齐必需章节：${missing.join(", ")}`,
              origin: "lint",
              originRef: `lint:${target.pageId}:${sha256Hex(missing.join(",")).slice(0, 12)}`,
              status: "pending",
              createdAt: nowIso,
              expiresAt: new Date(now.getTime() + PROPOSAL_TTL_DAYS * 86_400_000).toISOString(),
            };
            await rt.proposals.save(proposal);
            const constraint = `补齐必需章节：${missing.join(", ")}`;
            for (const issue of issues) {
              if (
                issue.errorType === "incomplete_page" &&
                issue.pageId === target.pageId &&
                issue.detail.startsWith("缺少必需章节")
              ) {
                rt.errorBook.openConstraint(issue.errorId, constraint, nowIso);
              }
            }
            const pub = await rt.publishProposal(proposal, exec);
            fixInfo = {
              proposalId: proposal.proposalId,
              status: pub.status,
              pageId: target.pageId,
            };
          } else {
            fixInfo = { status: "no_auto_fix" };
          }
        }
        const fixText = fixInfo
          ? `\n修复：${fixInfo.status === "no_auto_fix" ? "无可自动修复项" : `提案 ${fixInfo.proposalId}（${fixInfo.status}）`}`
          : "";
        const HS = report.health.summary;
        const healthText =
          HS.conflicts + HS.missingApplicability + HS.stale > 0
            ? `\n健康巡检建议（仅报告不自动修改）：冲突候选 ${HS.conflicts}、适用性标签缺失 ${HS.missingApplicability}、过期/长期未更新候选 ${HS.stale}`
            : "";
        const drift = report.health.baselineDrift;
        const driftText =
          drift?.state === "changed"
            ? `\n工作区基线漂移：${drift.detail}${drift.affectedPageIds.length > 0 ? `（页面：${drift.affectedPageIds.join("、")}）` : ""}`
            : drift?.state === "not_imported"
              ? `\n工作区基线：${drift.detail}`
              : "";
        const text = `Lint ${report.ok ? "通过" : `发现 ${issues.length} 项问题`}（页面 ${report.pages}，错误簿未关闭 ${report.errorBookOpen}，过期来源 ${report.staleSourceCount}）：\n${lines.join("\n")}${healthText}${driftText}${fixText}`;
        return okEnvelope(text, { ...report, ...(fixInfo ? { fix: fixInfo } : {}) }, !report.ok);
      }),
  );
}
