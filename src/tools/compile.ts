/**
 * awiki_compile：证据片段/摘要 → 结构化页面草稿 → 校验 → 提案 → 审批提交。
 * 职责：校验输入与元数据、解析 docId/chunkIds/summary、调用编译器自动选页与 LLM 增强、提交审批。
 * 边界：不绕过审批；不自动写入未校验页面；单次最多 12 个片段，不静默截断超限输入。
 * 失败模式：非法输入/校验失败 AW_BAD_REQUEST；文档或片段缺失 AW_NOT_FOUND；审批拒绝/待审 NOT_APPROVED。
 * 质量属性：FR-12、FR-15、UP-02、REL-06。
 */
import { objectSchema } from "../contracts/tools";
import { DomainError, failEnvelope, okEnvelope } from "../contracts/errors";
import { validateAppliesTo } from "../shared/applicability";
import { PAGE_TYPES } from "../engines/compiler-validation";
import { collectBaselineAffectedPages } from "../engines/health";
import { makeTool, type ToolRuntime } from "./types";
import { signalOf } from "../host/runtime-lifecycle";
import { asObject, guarded, optBool, optStr } from "./validate";
import { optToolKb } from "./kb";
import { runSessionReviewCompile } from "./compile-session-review";

const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

const COMPILE_SCHEMA = objectSchema({
  docId: {
    type: "string",
    description: "证据文档 ID（≤128 字符）；省略 chunkIds 时编译该文档前 12 个片段",
  },
  workspaceBaseline: {
    type: "boolean",
    description:
      "扫描当前工作区（package.json/README.md/AGENTS.md/docs/*.md）生成 workspace_scan 事实基线证据并编译；独立来源，不与 docId/chunkIds/summary 同用",
  },
  chunkIds: {
    type: "array",
    items: { type: "integer" },
    description: "用于生成页面的片段序号（0-based，最多 12 个；须与 docId 同时提供）",
  },
  summary: { type: "string", description: "补充摘要或页面主题（≤4000 字符）；可单独作为来源" },
  sessionReview: {
    type: "boolean",
    description:
      "独立模式：从最近已结束会话（宿主 sessionQuery）确定性生成跨会话复盘经验提案，经审批提交；不能与其它来源/元数据字段同用",
  },
  sessionWindow: {
    type: "integer",
    description:
      "会话复盘窗口：最近 N 个已结束会话（2–20，默认 3）；越界拒绝，仅与 sessionReview:true 同用",
  },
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
  appliesTo: {
    type: "object",
    description:
      "适用范围：{language?, versionRange?, environment?}，versionRange 为 SemVer 子集（如 >=17 <21）",
    properties: {
      language: { type: "string", description: "语言/运行时（如 java/node/python/react）" },
      versionRange: { type: "string", description: "版本范围（如 >=17 <21、^1.2、17.x）" },
      environment: { type: "string", description: "环境（如 browser/node/docker）" },
    },
  },
  validFrom: {
    type: "string",
    description: "生效起始时点（ISO 日期/时间，可选的 as-of 过滤字段）",
  },
  validUntil: { type: "string", description: "失效时点（ISO 日期/时间，<= 查询时点则不再活跃）" },
  supersededBy: { type: "string", description: "取代当前页面的同库页面 ID（设置该页视为不活跃）" },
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
    "把证据片段/摘要编译为带必需章节与来源引用的 Wiki 页面提案（自动关联同库相关页 k≤5）；或传 sessionReview:true 从最近已结束会话生成跨会话复盘提案；校验通过后提交审批，失败会记入错误簿。",
    COMPILE_SCHEMA,
    (raw, exec) =>
      guarded(async () => {
        const args = raw === undefined ? {} : asObject(raw);
        const signal = signalOf(exec);
        if (optBool(args, "sessionReview", false)) {
          return runSessionReviewCompile(rt, args, exec);
        }
        const workspaceBaseline = optBool(args, "workspaceBaseline", false);
        let docId = optStr(args, "docId", 128);
        let summary = optStr(args, "summary", 4000);
        let baselineMeta: Record<string, unknown> | undefined;
        if (workspaceBaseline) {
          if (docId || args.chunkIds !== undefined || summary) {
            throw new DomainError(
              "AW_BAD_REQUEST",
              "workspaceBaseline 是独立来源，不能与 docId/chunkIds/summary 同时使用",
              "仅传 workspaceBaseline:true，或移除它改用文档/摘要来源",
            );
          }
          const workspace =
            typeof rt.resolveWorkspaceDir === "function"
              ? await rt.resolveWorkspaceDir(exec)
              : undefined;
          const prepared = await rt.importer.planWorkspaceBaseline(
            workspace ? { workspaceDir: workspace.dir } : {},
          );
          const plan = prepared.plan;
          const previous = await rt.index
            .getDocument(prepared.baseline.docId)
            .catch(() => undefined);
          const imported =
            plan.kind === "unchanged"
              ? plan.result
              : await rt.importer.executeImport(plan, signal ? { signal } : {});
          const changed =
            previous !== undefined && plan.kind === "ready" && previous.sha256 !== plan.sha256;
          const affectedPageIds = changed
            ? collectBaselineAffectedPages(await rt.wiki.listPages(), prepared.baseline.docId)
            : [];
          docId = imported.docId;
          baselineMeta = {
            docId,
            workspaceHash: prepared.baseline.workspaceHash,
            workspaceSource: workspace?.source ?? "default",
            ...(typeof prepared.baseline.sourceMeta.workspaceName === "string"
              ? { workspaceName: prepared.baseline.sourceMeta.workspaceName }
              : {}),
            capturedAt: imported.sourceMeta?.capturedAt ?? prepared.baseline.sourceMeta.capturedAt,
            scannedFiles: prepared.baseline.scannedFiles,
            unchanged: plan.kind === "unchanged",
            ...(changed ? { changed: true, affectedPageIds } : {}),
          };
        }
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
        if (!docId && !summary) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            "awiki_compile 需要至少一个来源：docId、docId+chunkIds、summary 或 workspaceBaseline",
            "提供 docId（可附 chunkIds）、summary 或 workspaceBaseline:true",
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
        const kb =
          optToolKb(rt.config, optStr(args, "kb", 40)) ??
          (workspaceBaseline ? "project" : undefined);
        const appliesToCheck =
          args.appliesTo !== undefined ? validateAppliesTo(args.appliesTo) : undefined;
        if (appliesToCheck && !appliesToCheck.ok) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            appliesToCheck.errors[0] ?? "appliesTo 非法",
            "appliesTo 仅支持 language/versionRange/environment，versionRange 使用 SemVer 子集语法",
          );
        }
        const validFrom = optStr(args, "validFrom", 40);
        const validUntil = optStr(args, "validUntil", 40);
        const supersededBy = optStr(args, "supersededBy", 64);
        if (supersededBy !== undefined && !PAGE_ID_RE.test(supersededBy)) {
          throw new DomainError(
            "AW_BAD_REQUEST",
            "supersededBy 非合法页面 ID",
            "使用同库页面的 kebab-case ID（≤64 字符）",
          );
        }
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
          ...(appliesToCheck?.value ? { appliesTo: appliesToCheck.value } : {}),
          ...(validFrom !== undefined ? { validFrom } : {}),
          ...(validUntil !== undefined ? { validUntil } : {}),
          ...(supersededBy !== undefined ? { supersededBy } : {}),
        };

        const result =
          docId && chunkIds && chunkIds.length > 0
            ? await rt.compiler.compileFromChunks({
                docId,
                chunkIds,
                ...common,
                ...(workspaceBaseline ? { replaceDocumentSources: true } : {}),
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
              ...(baselineMeta ? { workspaceBaseline: baselineMeta } : {}),
            },
            degraded,
          );
        }
        const proposal = result.proposal;
        const pub = await rt.publishProposal(proposal, exec);
        if (pub.status === "committed") {
          const changedAffected =
            baselineMeta?.changed === true && Array.isArray(baselineMeta.affectedPageIds)
              ? (baselineMeta.affectedPageIds as string[])
              : [];
          const driftHint =
            baselineMeta?.changed !== true
              ? ""
              : changedAffected.length > 0
                ? `工作区基线已变化，以下页面仍引用旧基线需复核：${changedAffected.join("、")}。`
                : "工作区基线已变化，当前没有页面引用旧基线。";
          return okEnvelope(
            `已编译并写入页面 ${proposal.targetPageId}（提案 ${proposal.proposalId}）。${driftHint}`,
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
              ...(baselineMeta ? { workspaceBaseline: baselineMeta } : {}),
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
            ...(baselineMeta ? { workspaceBaseline: baselineMeta } : {}),
          },
          degraded,
        );
      }),
  );
}
