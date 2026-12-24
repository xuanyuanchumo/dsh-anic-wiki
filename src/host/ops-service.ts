/**
 * 工作台运维服务（FR-58/FR-59）：提案详情只读投影、知识包管理代理、LLM Wiki 编译概览与只读预览。
 * 职责：白名单投影提案详情；校验并委派知识包受控写；聚合编译素材/最近编译提案/Error Book 计数；
 *       以 preview=true 调编译器执行确定性编译预览（不调用 LLM、不写 ErrorBook、不落盘提案）。
 * 边界：不提供审批/写入/删除知识内容入口；不返回绝对路径/来源原文；不访问网络。
 * 失败模式：非法 ID/参数/知识库返回稳定 UiOpError（400/404）；底层失败按 DomainError 上抛。
 * 质量属性：FR-58、FR-59、SEC-03、SEC-06、PERF-05、MNT-01。
 */
import type { LexicalIndex, ProposalRecord, WikiStore } from "../contracts/ports";
import type { ProposalStore } from "../stores/proposal-store";
import type { ErrorBookStore } from "../stores/errorbook-store";
import type {
  CompileFromChunksInput,
  CompileInput,
  CompileResult,
} from "../engines/compiler-types";
import type { StorageController } from "./storage-controller-types";
import type { MaintenanceService } from "./maintenance-service";
import { UiOpError } from "./ops-errors";
import { cleanKnowledgeText } from "../core/knowledge-clean";
import { sanitizeInlineText, sanitizeUntrusted, truncateSafe } from "../core/sanitize";
import { normalizeKnowledgeBaseId } from "../shared/knowledge-bases";
import { isProposalExpired, parseProposalRecord } from "../shared/proposal-record";
import {
  PROPOSAL_ID_RE,
  validateCompilePreviewRequest,
  validatePackActionRequest,
  type CompileOverviewDto,
  type CompilePreviewDto,
  type CompilePreviewRequestDto,
  type PacksDto,
  type ProposalDetailDto,
} from "../shared/ops-dto";
import {
  validateMaintenanceRequest,
  type MaintenanceDto,
  type MaintenanceRunDto,
} from "../shared/maintenance-dto";

export interface OpsServiceDeps {
  index: LexicalIndex;
  wiki: Pick<WikiStore, "getPage">;
  proposals: Pick<ProposalStore, "get" | "listAll">;
  compiler: {
    compileFromChunks(input: CompileFromChunksInput): Promise<CompileResult>;
    compile(input: CompileInput): Promise<CompileResult>;
  };
  errorBook: Pick<ErrorBookStore, "openCount">;
  storage: Pick<StorageController, "packsSnapshot" | "managePack">;
  maintenance?: Pick<MaintenanceService, "snapshot" | "run">;
  knownKbIds: () => string[];
  defaultKbId: () => string;
  llmEnabled: () => boolean;
  now: () => Date;
  degraded: () => string[];
  pageExists?: (pageId: string) => Promise<boolean>;
}

export interface OpsUiServices {
  proposalDetail(proposalId: string): Promise<ProposalDetailDto>;
  packs(): Promise<PacksDto>;
  managePack(body: unknown): Promise<PacksDto>;
  compileOverview(kbRaw?: string): Promise<CompileOverviewDto>;
  compilePreview(body: unknown): Promise<CompilePreviewDto>;
  maintenance?(): Promise<MaintenanceDto>;
  runMaintenance?(body: unknown): Promise<MaintenanceRunDto>;
}

const BODY_PREVIEW_CHARS = 12_000;
const COMPILE_OVERVIEW_DOCS_MAX = 60;
const COMPILE_RECENT_MAX = 5;

function clipChars(text: string, max: number): { text: string; truncated: boolean } {
  const chars = Array.from(text);
  if (chars.length <= max) return { text, truncated: false };
  return { text: `${chars.slice(0, max).join("")}\n…`, truncated: true };
}

function safeLabel(raw: unknown, max = 120): string {
  return sanitizeInlineText(typeof raw === "string" ? raw : "", max);
}

export function createOpsServices(deps: OpsServiceDeps): OpsUiServices {
  const knownKb = (): string[] => {
    try {
      const ids = deps.knownKbIds();
      if (ids.length > 0) return ids;
    } catch {
      /* fall through */
    }
    return ["general", "project", "experience"];
  };
  const resolveKb = (raw: string | undefined): string => {
    if (raw === undefined || raw.trim() === "") {
      return normalizeKnowledgeBaseId(deps.defaultKbId()) ?? "general";
    }
    const normalized = normalizeKnowledgeBaseId(raw);
    if (!normalized || !knownKb().includes(normalized)) {
      throw new UiOpError("unknown_kb", "知识库不存在", "从知识库列表选择有效知识库", 400);
    }
    return normalized;
  };

  const projectProposal = async (rec: ProposalRecord): Promise<ProposalDetailDto> => {
    const nowMs = deps.now().getTime();
    const expiresMs = Date.parse(rec.expiresAt);
    const pending = rec.status === "pending";
    const expired = rec.status === "expired" || (pending && isProposalExpired(rec, nowMs));
    const daysRemaining =
      pending && Number.isFinite(expiresMs)
        ? Math.max(0, Math.ceil((expiresMs - nowMs) / 86_400_000))
        : 0;
    const cleanedBody = cleanKnowledgeText(rec.patch.body).text;
    const body = clipChars(cleanedBody, BODY_PREVIEW_CHARS);
    let targetPageExists = false;
    try {
      targetPageExists = deps.pageExists
        ? await deps.pageExists(rec.targetPageId)
        : Boolean(await deps.wiki.getPage(rec.targetPageId));
    } catch {
      targetPageExists = false;
    }
    const patch = rec.patch;
    const kbId = patch.kbId ?? rec.kbId;
    return {
      proposalId: rec.proposalId,
      kind: rec.kind,
      status: rec.status,
      origin: rec.origin,
      targetPageId: rec.targetPageId,
      ...(kbId ? { kbId } : {}),
      summary: truncateSafe(
        sanitizeUntrusted(cleanKnowledgeText(rec.summary).text).replace(/\s+/g, " "),
        300,
        "…",
      ),
      createdAt: rec.createdAt,
      expiresAt: rec.expiresAt,
      expired,
      daysRemaining,
      baseSha256: rec.baseSha256,
      sources: rec.sources.slice(0, 20).map((s) => s.slice(0, 160)),
      targetPageExists,
      patch: {
        operation: patch.operation,
        title: truncateSafe(sanitizeUntrusted(patch.title), 160, "…"),
        type: patch.type,
        summary: truncateSafe(sanitizeUntrusted(cleanKnowledgeText(patch.summary).text), 300, "…"),
        bodyPreview: body.text,
        bodyTruncated: body.truncated,
        tags: patch.tags.slice(0, 20).map((t) => t.slice(0, 80)),
        aliases: patch.aliases.slice(0, 20).map((a) => a.slice(0, 80)),
        sources: patch.sources.slice(0, 20).map((s) => s.slice(0, 160)),
        ...(kbId ? { kbId } : {}),
        ...(patch.validFrom ? { validFrom: patch.validFrom.slice(0, 64) } : {}),
        ...(patch.validUntil ? { validUntil: patch.validUntil.slice(0, 64) } : {}),
        ...(patch.supersededBy ? { supersededBy: patch.supersededBy.slice(0, 64) } : {}),
      },
      degraded: deps.degraded(),
    };
  };

  const compilePreview = async (input: CompilePreviewRequestDto): Promise<CompilePreviewDto> => {
    const kbId = resolveKb(input.kb);
    let result: CompileResult;
    if (input.docId) {
      const doc = await deps.index.getDocument(input.docId);
      if (!doc || (doc.kbId ?? "general") !== kbId) {
        throw new UiOpError(
          "document_not_found",
          "证据文档不存在或不属于目标知识库",
          "刷新文档列表后重试",
          404,
        );
      }
      let chunkIds = input.chunkIds;
      if (!chunkIds || chunkIds.length === 0) {
        const chunks = await deps.index.listChunks(input.docId);
        chunkIds = chunks.slice(0, 12).map((chunk) => chunk.chunkId);
        if (chunkIds.length === 0) {
          throw new UiOpError("chunk_not_found", "证据文档没有可用片段", "重新导入文档后再试", 404);
        }
      }
      result = await deps.compiler.compileFromChunks({
        docId: input.docId,
        chunkIds,
        wikiIndex: deps.index,
        kbId,
        preview: true,
        ...(input.summary ? { summary: input.summary } : {}),
        ...(input.title ? { title: input.title } : {}),
        ...(input.type ? { type: input.type as NonNullable<CompileInput["type"]> } : {}),
        ...(input.tags ? { tags: input.tags } : {}),
        ...(input.aliases ? { aliases: input.aliases } : {}),
        ...(input.relatedPageIds ? { relatedPageIds: input.relatedPageIds } : {}),
      });
    } else {
      result = await deps.compiler.compile({
        ...(input.summary ? { summary: input.summary } : {}),
        kbId,
        preview: true,
        ...(input.title ? { title: input.title } : {}),
        ...(input.type ? { type: input.type as NonNullable<CompileInput["type"]> } : {}),
        ...(input.tags ? { tags: input.tags } : {}),
        ...(input.aliases ? { aliases: input.aliases } : {}),
        ...(input.relatedPageIds ? { relatedPageIds: input.relatedPageIds } : {}),
      });
    }
    const rec = result.proposal;
    let draft: CompilePreviewDto["draft"] = null;
    if (rec) {
      const body = clipChars(cleanKnowledgeText(rec.patch.body).text, BODY_PREVIEW_CHARS);
      draft = {
        pageId: rec.targetPageId,
        title: safeLabel(rec.patch.title, 120),
        type: rec.patch.type,
        summary: truncateSafe(sanitizeUntrusted(rec.patch.summary), 300, "…"),
        bodyPreview: body.text,
        bodyTruncated: body.truncated,
        tags: rec.patch.tags.slice(0, 20),
        aliases: rec.patch.aliases.slice(0, 20),
        relatedPageIds: (result.relatedPageIds ?? []).slice(0, 10),
        sources: rec.patch.sources.slice(0, 20),
      };
    }
    return {
      ok: result.ok,
      draft,
      errors: result.validation.errors.map((e) => ({
        errorType: e.errorType,
        pageId: e.pageId,
        detail: truncateSafe(sanitizeUntrusted(String(e.detail ?? "")), 240, "…"),
      })),
      degraded: [...(result.degraded ? ["preview_degraded"] : []), ...deps.degraded()],
    };
  };

  return {
    async proposalDetail(proposalId: string): Promise<ProposalDetailDto> {
      const id = proposalId.trim();
      if (!PROPOSAL_ID_RE.test(id)) {
        throw new UiOpError("invalid_proposal_id", "提案 ID 非法", "从提案列表选择条目后重试", 400);
      }
      const stored = await deps.proposals.get(id);
      if (!stored) {
        throw new UiOpError("proposal_not_found", "提案不存在或已过期清理", "刷新提案列表", 404);
      }
      const parsed = parseProposalRecord(stored, id);
      if (!parsed.ok) {
        throw new UiOpError(
          "proposal_corrupt",
          `提案记录损坏，无法展示（${parsed.detail}）`,
          "删除损坏提案文件或重新生成提案",
          400,
        );
      }
      return projectProposal(parsed.record);
    },
    packs: () => deps.storage.packsSnapshot(),
    async managePack(body: unknown): Promise<PacksDto> {
      const parsed = validatePackActionRequest(body);
      if (!parsed.ok || !parsed.value) {
        throw new UiOpError(
          "invalid_pack_action",
          "知识包操作参数无效",
          "传入 action(enable/disable/reimport) 与合法 packId",
          400,
        );
      }
      return deps.storage.managePack(parsed.value.action, parsed.value.packId);
    },
    async compileOverview(kbRaw?: string): Promise<CompileOverviewDto> {
      const kbId = resolveKb(kbRaw);
      const docs = (await deps.index.listDocuments())
        .filter((doc) => (doc.kbId ?? "general") === kbId)
        .map((doc) => ({
          docId: doc.docId,
          title:
            safeLabel(doc.sourceMeta?.pageTitle, 120) ||
            safeLabel(doc.sourceName, 120) ||
            doc.docId,
          kbId,
          sourceType: doc.sourceType ?? "file",
          chunkCount: doc.chunkCount,
        }))
        .sort((a, b) =>
          a.title < b.title ? -1 : a.title > b.title ? 1 : a.docId < b.docId ? -1 : 1,
        );
      const recentProposals = (await deps.proposals.listAll())
        .filter((p) => p.origin === "compile" && (p.kbId ?? p.patch.kbId ?? "general") === kbId)
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
        .slice(0, COMPILE_RECENT_MAX)
        .map((p) => ({
          proposalId: p.proposalId,
          targetPageId: p.targetPageId,
          status: p.status,
          summary: truncateSafe(sanitizeUntrusted(cleanKnowledgeText(p.summary).text), 160, "…"),
          createdAt: p.createdAt,
        }));
      return {
        kbId,
        llmEnabled: Boolean(deps.llmEnabled()),
        documents: docs.slice(0, COMPILE_OVERVIEW_DOCS_MAX),
        truncated: docs.length > COMPILE_OVERVIEW_DOCS_MAX,
        recentProposals,
        errorBookOpen: deps.errorBook.openCount(),
        degraded: deps.degraded(),
      };
    },
    async compilePreview(body: unknown): Promise<CompilePreviewDto> {
      const parsed = validateCompilePreviewRequest(body);
      if (!parsed.ok || !parsed.value) {
        throw new UiOpError(
          "invalid_body",
          "编译预览请求无效",
          "提供 docId/summary 至少一项并检查字段长度与类型",
          400,
        );
      }
      return compilePreview(parsed.value);
    },
    ...(deps.maintenance
      ? {
          maintenance: () => deps.maintenance!.snapshot(),
          async runMaintenance(body: unknown): Promise<MaintenanceRunDto> {
            const parsed = validateMaintenanceRequest(body);
            if (!parsed.ok || !parsed.value) {
              throw new UiOpError(
                "invalid_maintenance_action",
                "维护操作参数无效",
                "传入 action(rebuild/commit/sync/backup) 之一",
                400,
              );
            }
            return deps.maintenance!.run(parsed.value.action);
          },
        }
      : {}),
  };
}

/** 运行期便利装配：从运行时对象提取知识库描述器/默认库/LLM 开关后委派 createOpsServices。 */
export interface RuntimeOpsInput extends Omit<
  OpsServiceDeps,
  "knownKbIds" | "defaultKbId" | "llmEnabled"
> {
  kbDescriptors: () => Array<{ id: string }>;
  cfg: { knowledgeBases: { defaultWrite: string }; compilation: { llm: { enabled: boolean } } };
}

export function createRuntimeOps(input: RuntimeOpsInput): OpsUiServices {
  const { kbDescriptors, cfg, ...rest } = input;
  return createOpsServices({
    ...rest,
    knownKbIds: () => kbDescriptors().map((kb) => kb.id),
    defaultKbId: () => cfg.knowledgeBases.defaultWrite,
    llmEnabled: () => cfg.compilation.llm.enabled,
  });
}
