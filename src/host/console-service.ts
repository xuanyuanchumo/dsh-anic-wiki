/**
 * 知识库详情 / 设置 / 模型切换 / 反馈 的 Host 应用服务。
 * 职责：为同源 HTTP 路由提供受控读写用例；配置与默认模型写入委派宿主 settings / agentDefaultModel 官方服务。
 * 边界：不直接读写宿主配置文件；不返回 sourcePath/密钥/模型凭据；不触达 Vault 内容写入。
 * 失败模式：统一抛 ConsoleError（带 code/status），由路由映射 JSON；宿主能力缺失按降级返回或 503。
 * 质量属性：FR-28、FR-31、SEC-01/03、COMPAT-02、EXT-03、REL-05。
 */
import type { AnicWikiConfig } from "../contracts/config";
import type { LexicalIndex } from "../contracts/ports";
import type { GovernanceEngine } from "../engines/governance";
import type {
  FeedbackListDto,
  FeedbackResultDto,
  HealthOverviewDto,
  KnowledgeBaseDetailDto,
  KnowledgeBaseDocumentItemDto,
  KnowledgeBasePageDetailDto,
  KnowledgeBasePageItemDto,
  ModelCurrentDto,
  ModelSwitchResultDto,
  SettingsDto,
} from "../shared/dto";
import {
  buildKnowledgeBaseSummaries,
  documentKnowledgeBaseId,
  normalizeKnowledgeBaseId,
  pageKnowledgeBaseId,
  type KnowledgeBaseDescriptor,
} from "../shared/knowledge-bases";
import { normalizeDocumentSourceType } from "../shared/document-source";
import {
  MAX_FEEDBACK_TARGET_CHARS,
  buildSettingsConfigDto,
  validateFeedbackRequest,
  validateModelSwitchRequest,
  validateSettingsPatch,
} from "../shared/settings";
import { getService, type HostLogger } from "./ctx-get";
import { readModelSettings, sameSelection, sanitizeSelection } from "./console-model";
import { findNamespace, isWritableDescribe, readSettingsService } from "./console-ns";
import {
  asPageType,
  clipText,
  MAX_NAME_CHARS,
  MAX_SUMMARY_CHARS,
  MAX_TITLE_CHARS,
  PAGE_ID_RE,
  projectPageDetail,
} from "./console-page";
import type { WikiStoreLike } from "./status-types";

const MAX_DETAIL_ITEMS = 50;
const DEFAULT_DETAIL_ITEMS = 20;

export class ConsoleError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly reason?: string,
  ) {
    super(reason ?? code);
    this.name = "ConsoleError";
  }
}

export interface ConsoleServiceDeps {
  ctx: unknown;
  config: AnicWikiConfig;
  descriptors: () => readonly KnowledgeBaseDescriptor[];
  index: Pick<LexicalIndex, "listDocuments">;
  wiki: WikiStoreLike;
  governance: GovernanceEngine;
  /** 只读健康巡检提供者（按知识库范围过滤）；缺失时 /health 返回 503 health_unavailable。 */
  health?: (kbId?: string) => Promise<HealthOverviewDto>;
  degraded: () => string[];
  logger?: HostLogger;
}

function asFiniteInt(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(0, Math.floor(value))
    : fallback;
}

export class ConsoleService {
  constructor(private readonly deps: ConsoleServiceDeps) {}

  private descriptors(): readonly KnowledgeBaseDescriptor[] {
    try {
      const list = this.deps.descriptors();
      if (list.length > 0) return list;
    } catch {
      /* 回退空列表 */
    }
    return [];
  }

  async getKnowledgeBaseDetail(
    kbIdRaw: unknown,
    limitRaw: number,
  ): Promise<KnowledgeBaseDetailDto> {
    const descriptors = this.descriptors();
    const kbId = normalizeKnowledgeBaseId(kbIdRaw);
    const descriptor = kbId ? descriptors.find((kb) => kb.id === kbId) : undefined;
    if (!descriptor) throw new ConsoleError(400, "unknown_kb");
    const limit = Math.max(
      1,
      Math.min(
        MAX_DETAIL_ITEMS,
        Number.isFinite(limitRaw) ? Math.floor(limitRaw) : DEFAULT_DETAIL_ITEMS,
      ),
    );
    const [docList, pageList] = await Promise.all([
      this.deps.index.listDocuments().catch(() => []),
      this.deps.wiki.listPages().catch(() => [] as unknown[]),
    ]);
    const docsInKb = docList.filter((doc) => documentKnowledgeBaseId(doc) === descriptor.id);
    const pagesInKb = pageList
      .map((page) => page as Record<string, unknown>)
      .filter(
        (page) =>
          pageKnowledgeBaseId({
            type: typeof page.type === "string" ? page.type : "other",
            ...(typeof page.kbId === "string" ? { kbId: page.kbId } : {}),
          }) === descriptor.id,
      );
    const summaries = buildKnowledgeBaseSummaries(
      descriptors,
      { [descriptor.id]: docsInKb.length },
      { [descriptor.id]: pagesInKb.length },
    );
    const summary = summaries.find((item) => item.id === descriptor.id) ?? summaries[0];
    if (!summary) throw new ConsoleError(400, "unknown_kb");

    const pages: KnowledgeBasePageItemDto[] = pagesInKb
      .map((page) => ({
        pageId: clipText(page.pageId, 200),
        title: clipText(page.title, MAX_TITLE_CHARS) || clipText(page.pageId, MAX_TITLE_CHARS),
        type: asPageType(page.type),
        summary: clipText(page.summary, MAX_SUMMARY_CHARS),
        updated: clipText(page.updated, 64),
        sources: Array.isArray(page.sources) ? Math.min(page.sources.length, 9999) : 0,
      }))
      .filter((page) => page.pageId !== "")
      .sort((a, b) =>
        a.updated < b.updated ? 1 : a.updated > b.updated ? -1 : a.pageId.localeCompare(b.pageId),
      );
    const documents: KnowledgeBaseDocumentItemDto[] = docsInKb
      .map((doc) => ({
        docId: clipText(doc.docId, 200),
        sourceName: clipText(doc.sourceName, MAX_NAME_CHARS) || "未命名文档",
        chunkCount: asFiniteInt(doc.chunkCount),
        importedAt: clipText(doc.importedAt, 64),
        sourceType: normalizeDocumentSourceType(doc.sourceType),
      }))
      .filter((doc) => doc.docId !== "")
      .sort((a, b) =>
        a.importedAt < b.importedAt
          ? 1
          : a.importedAt > b.importedAt
            ? -1
            : a.docId.localeCompare(b.docId),
      );

    const configuredDefault = normalizeKnowledgeBaseId(
      this.deps.config.knowledgeBases.defaultWrite,
    );
    const scope = this.deps.config.knowledgeBases.recallScope ?? [];
    const recallScopeAll = scope.length === 0;
    return {
      kb: summary,
      isDefaultWrite: configuredDefault === descriptor.id,
      inRecallScope: recallScopeAll || scope.includes(descriptor.id),
      recallScopeAll,
      pages: pages.slice(0, limit),
      documents: documents.slice(0, limit),
      truncated: pages.length > limit || documents.length > limit,
      degraded: Array.from(new Set(this.deps.degraded())),
    };
  }

  async getKnowledgeBasePageDetail(
    kbIdRaw: unknown,
    pageIdRaw: unknown,
  ): Promise<KnowledgeBasePageDetailDto> {
    const descriptors = this.descriptors();
    const kbId = normalizeKnowledgeBaseId(kbIdRaw);
    const descriptor = kbId ? descriptors.find((kb) => kb.id === kbId) : undefined;
    if (!descriptor) throw new ConsoleError(400, "unknown_kb");
    const pageId = typeof pageIdRaw === "string" ? pageIdRaw.trim() : "";
    if (!PAGE_ID_RE.test(pageId)) throw new ConsoleError(400, "invalid_page_id");
    let raw: unknown;
    try {
      if (typeof this.deps.wiki.getPage === "function") {
        raw = await this.deps.wiki.getPage(pageId);
      } else {
        const list = await this.deps.wiki.listPages();
        raw = list.find(
          (item) =>
            item !== null &&
            typeof item === "object" &&
            (item as Record<string, unknown>).pageId === pageId,
        );
      }
    } catch {
      throw new ConsoleError(503, "unavailable");
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      throw new ConsoleError(404, "page_not_found");
    }
    const page = raw as Record<string, unknown>;
    const ownerKb = pageKnowledgeBaseId({
      type: typeof page.type === "string" ? page.type : "other",
      ...(typeof page.kbId === "string" ? { kbId: page.kbId } : {}),
    });
    if (ownerKb !== descriptor.id) throw new ConsoleError(404, "page_not_found");
    return projectPageDetail(page, descriptor.id, pageId, this.deps.degraded());
  }
  /** 只读健康巡检总览（/health?kb=）：缺少提供者 503；未知知识库 400 unknown_kb。 */
  async getHealthOverview(kbIdRaw: unknown): Promise<HealthOverviewDto> {
    const raw = typeof kbIdRaw === "string" ? kbIdRaw.trim().toLowerCase() : "";
    const scoped = raw !== "" && raw !== "all";
    const scope = scoped ? normalizeKnowledgeBaseId(raw) : undefined;
    if (scoped && (!scope || !this.descriptors().some((kb) => kb.id === scope))) {
      throw new ConsoleError(400, "unknown_kb");
    }
    if (!this.deps.health) throw new ConsoleError(503, "health_unavailable");
    return await this.deps.health(scope);
  }
  async readSettingsSnapshot(): Promise<SettingsDto> {
    const settings = readSettingsService(this.deps.ctx);
    const found = findNamespace(settings);
    const writable = found.descriptor ? isWritableDescribe(settings, found.descriptor) : false;
    const editable = found.reason === "ok" && writable;
    return {
      editable,
      settingsReason: editable ? "ok" : found.reason === "ok" ? "settings_readonly" : found.reason,
      ...(found.descriptor ? { revision: found.descriptor.revision as number } : {}),
      degraded: Array.from(new Set(this.deps.degraded())),
      config: buildSettingsConfigDto(this.deps.config, this.descriptors()),
      model: await readModelSettings(this.deps.ctx),
    };
  }

  async updateConfig(rawBody: unknown): Promise<SettingsDto> {
    const settings = readSettingsService(this.deps.ctx);
    if (
      !settings ||
      typeof settings.update !== "function" ||
      typeof settings.describe !== "function"
    ) {
      throw new ConsoleError(503, "settings_unavailable");
    }
    const found = findNamespace(settings);
    if (found.reason === "settings_unavailable")
      throw new ConsoleError(503, "settings_unavailable");
    if (found.reason !== "ok" || !found.descriptor) {
      throw new ConsoleError(
        400,
        found.reason === "namespace_missing" ? "settings_unavailable" : found.reason,
      );
    }
    if (!isWritableDescribe(settings, found.descriptor)) {
      throw new ConsoleError(400, "settings_readonly");
    }
    if (
      !rawBody ||
      typeof rawBody !== "object" ||
      Array.isArray(rawBody) ||
      !Number.isInteger((rawBody as Record<string, unknown>).expectedRevision) ||
      ((rawBody as Record<string, unknown>).expectedRevision as number) < 0
    ) {
      throw new ConsoleError(400, "invalid_body");
    }
    const expectedRevision = (rawBody as Record<string, unknown>).expectedRevision as number;
    const currentKb = this.deps.config.knowledgeBases;
    const parsed = validateSettingsPatch(rawBody, {
      descriptors: this.descriptors(),
      defaultWrite: currentKb.defaultWrite,
      recallScope: currentKb.recallScope,
    });
    if (!parsed.ok) {
      const code =
        parsed.reason === "unknown_kb"
          ? "unknown_kb"
          : parsed.reason === "kb_in_use"
            ? "kb_in_use"
            : "invalid_patch";
      throw new ConsoleError(400, code, parsed.reason);
    }
    try {
      await settings.update(found.descriptor.ns, parsed.value, expectedRevision);
    } catch (err) {
      const code = (err as { code?: string } | null)?.code;
      if (code === "SETTINGS_CONFLICT") throw new ConsoleError(409, "settings_conflict");
      const message = err instanceof Error ? err.message : String(err);
      this.deps.logger?.warn?.(`anic-wiki: 配置更新被宿主拒绝：${message.slice(0, 160)}`);
      throw new ConsoleError(400, "settings_rejected", message.slice(0, 160));
    }
    return this.readSettingsSnapshot();
  }

  async switchModel(rawBody: unknown): Promise<ModelSwitchResultDto> {
    const parsed = validateModelSwitchRequest(rawBody);
    if (!parsed.ok)
      throw new ConsoleError(
        400,
        parsed.reason === "invalid_body" ? "invalid_body" : "model_unknown",
        parsed.reason,
      );
    const defaultModel = getService(this.deps.ctx, "agentDefaultModel");
    if (!defaultModel || typeof defaultModel.saveSelection !== "function") {
      throw new ConsoleError(503, "model_switch_unavailable");
    }
    const modelSettings = await readModelSettings(this.deps.ctx);
    const group = modelSettings.groups.find((item) => item.id === parsed.value.provider);
    const model = group?.models.find((item) => item.id === parsed.value.model);
    if (!group || !model) {
      throw new ConsoleError(
        400,
        modelSettings.groups.length === 0 ? "model_unavailable" : "model_unknown",
      );
    }
    let reasoningEffort = parsed.value.reasoningEffort;
    if (reasoningEffort !== undefined) {
      if (!model.reasoningEfforts.some((effort) => effort.id === reasoningEffort)) {
        throw new ConsoleError(400, "model_unknown", "invalid_reasoning_effort");
      }
    } else if (model.defaultReasoningEffort !== undefined) {
      reasoningEffort = model.defaultReasoningEffort;
    }
    const desired: ModelCurrentDto = {
      provider: group.id,
      model: model.id,
      ...(reasoningEffort ? { reasoningEffort } : {}),
    };
    try {
      await defaultModel.saveSelection(desired);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.deps.logger?.warn?.(`anic-wiki: 默认模型保存失败：${message.slice(0, 160)}`);
      throw new ConsoleError(503, "model_switch_unavailable");
    }
    const after = sanitizeSelection(defaultModel.currentSelection?.());
    if (!after || !sameSelection(after, desired)) {
      throw new ConsoleError(503, "model_switch_unavailable");
    }
    return { current: after };
  }

  submitFeedback(rawBody: unknown): FeedbackResultDto {
    const parsed = validateFeedbackRequest(rawBody);
    if (!parsed.ok) {
      throw new ConsoleError(
        400,
        parsed.reason === "invalid_body" ? "invalid_body" : "bad_request",
        parsed.reason,
      );
    }
    const rec = this.deps.governance.recordFeedback(
      parsed.value.kind,
      parsed.value.targetId,
      parsed.value.note ?? "",
    );
    return {
      recorded: true,
      kind: rec.kind,
      targetId: rec.targetId,
      noteHash: rec.noteHash,
      createdAt: rec.createdAt,
    };
  }

  /** 最近反馈记录（倒序，仅类型/目标 ID/说明哈希/时间；不返回说明原文）。 */
  listFeedback(limitRaw: number): FeedbackListDto {
    const limit = Math.max(
      1,
      Math.min(
        MAX_DETAIL_ITEMS,
        Number.isFinite(limitRaw) ? Math.floor(limitRaw) : DEFAULT_DETAIL_ITEMS,
      ),
    );
    const items = this.deps.governance
      .listFeedback()
      .slice(-limit)
      .reverse()
      .map((rec) => ({
        kind: rec.kind,
        targetId: clipText(rec.targetId, MAX_FEEDBACK_TARGET_CHARS),
        noteHash: clipText(rec.noteHash, 64),
        createdAt: clipText(rec.createdAt, 64),
      }))
      .filter((rec) => rec.targetId !== "");
    return { items };
  }
}

export function createConsoleService(deps: ConsoleServiceDeps): ConsoleService {
  return new ConsoleService(deps);
}
