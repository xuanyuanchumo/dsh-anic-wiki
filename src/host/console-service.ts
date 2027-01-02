/**
 * 知识库详情 / 设置 / 模型切换 / 反馈 的 Host 应用服务。
 * 职责：为同源 HTTP 路由提供受控读写用例；配置与插件自有模型写入委派宿主 settings 服务（模型仅写插件命名空间）。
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
  KnowledgeBaseDetailFilters,
  KnowledgeBaseDocumentDetailDto,
  KnowledgeBasePageDetailDto,
  KnowledgeBaseStudyResultDto,
  ModelSwitchResultDto,
  SettingsDto,
} from "../shared/dto";
import { normalizeKnowledgeBaseId } from "../shared/knowledge-bases";
import {
  MAX_FEEDBACK_TARGET_CHARS,
  buildSettingsConfigDto,
  validateFeedbackRequest,
  validateSettingsPatch,
} from "../shared/settings";
import type { HostLogger } from "./ctx-get";
import { readModelSettings } from "./console-model";
import { switchPluginModel } from "./console-model-switch";
import { findNamespace, isWritableDescribe, readSettingsService } from "./console-ns";
import { clipText } from "./console-page";
import { ConsoleError } from "./console-error";
import {
  DEFAULT_DETAIL_ITEMS,
  MAX_DETAIL_ITEMS,
  getKnowledgeBaseDetail,
  getKnowledgeBaseDocumentDetail,
  getKnowledgeBasePageDetail,
} from "./console-kb";
import { studyKnowledgeBase } from "./console-study";
import type { LlmTextCompleter } from "./llm-adapter";
import type { KnowledgeBaseDescriptor } from "../shared/knowledge-bases";
import type { WikiStoreLike } from "./status-types";

export { ConsoleError } from "./console-error";

export interface ConsoleServiceDeps {
  ctx: unknown;
  config: AnicWikiConfig;
  descriptors: () => readonly KnowledgeBaseDescriptor[];
  index: Pick<LexicalIndex, "listDocuments"> &
    Partial<Pick<LexicalIndex, "getDocument" | "listChunks" | "getChunk">>;
  wiki: WikiStoreLike;
  governance: GovernanceEngine;
  /** 只读健康巡检提供者（按知识库范围过滤）；缺失时 /health 返回 503 health_unavailable。 */
  health?: (kbId?: string) => Promise<HealthOverviewDto>;
  degraded: () => string[];
  /** 已保存但需重载插件后生效的结构性配置字段路径；缺省不返回该字段（旧测试/旧 Host fail-soft）。 */
  restartRequired?: () => string[];
  /** 学习辅助宿主模型适配器；缺失时 /kb/study 返回 503 llm_unavailable。 */
  llm?: LlmTextCompleter;
  /** 知识库流转汇总：待审/全部提案计数（按 kb）；缺失时 flow 提案计数为 0。 */
  proposalStats?: (kbId: string) => Promise<{ pending: number; total: number }>;
  now?: () => Date;
  logger?: HostLogger;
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

  private kbDeps() {
    return {
      config: this.deps.config,
      descriptors: () => this.descriptors(),
      index: this.deps.index,
      wiki: this.deps.wiki,
      degraded: () => this.deps.degraded(),
      ...(this.deps.proposalStats ? { proposalStats: this.deps.proposalStats } : {}),
      ...(this.deps.now ? { now: () => this.deps.now!().toISOString() } : {}),
    };
  }

  async getKnowledgeBaseDetail(
    kbIdRaw: unknown,
    limitRaw: number,
    pageRaw: number = 1,
    docPageRaw: number = 1,
    filters: KnowledgeBaseDetailFilters = {},
  ): Promise<KnowledgeBaseDetailDto> {
    return getKnowledgeBaseDetail(this.kbDeps(), kbIdRaw, limitRaw, pageRaw, docPageRaw, filters);
  }

  async getKnowledgeBasePageDetail(
    kbIdRaw: unknown,
    pageIdRaw: unknown,
  ): Promise<KnowledgeBasePageDetailDto> {
    return getKnowledgeBasePageDetail(this.kbDeps(), kbIdRaw, pageIdRaw);
  }

  async getKnowledgeBaseDocumentDetail(
    kbIdRaw: unknown,
    docIdRaw: unknown,
    pageRaw: number = 1,
    limitRaw: number = 3,
    focusChunkIdRaw?: unknown,
  ): Promise<KnowledgeBaseDocumentDetailDto> {
    return getKnowledgeBaseDocumentDetail(
      this.kbDeps(),
      kbIdRaw,
      docIdRaw,
      pageRaw,
      limitRaw,
      focusChunkIdRaw,
    );
  }

  async studyKnowledgeBasePage(
    rawBody: unknown,
    signal?: AbortSignal,
  ): Promise<KnowledgeBaseStudyResultDto> {
    return studyKnowledgeBase(
      {
        ...this.kbDeps(),
        now: this.deps.now ?? (() => new Date()),
        ...(this.deps.llm ? { llm: this.deps.llm } : {}),
        ...(this.deps.logger ? { logger: this.deps.logger } : {}),
      },
      rawBody,
      signal,
    );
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
    const restart = this.deps.restartRequired?.() ?? [];
    const writableReason = found.reason === "ok" ? "settings_readonly" : found.reason;
    return {
      editable,
      settingsReason: editable ? "ok" : found.reason === "ok" ? "settings_readonly" : found.reason,
      ...(found.descriptor ? { revision: found.descriptor.revision as number } : {}),
      degraded: Array.from(new Set(this.deps.degraded())),
      config: buildSettingsConfigDto(this.deps.config, this.descriptors()),
      model: await readModelSettings(this.deps.ctx, {
        pluginConfig: this.deps.config.model,
        pluginWritable: editable,
        writableReason,
      }),
      ...(restart.length > 0 ? { restartRequired: restart } : {}),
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
    if (found.reason === "settings_unavailable" || found.reason === "namespace_missing") {
      throw new ConsoleError(503, "settings_unavailable");
    }
    if (found.reason !== "ok" || !found.descriptor) {
      throw new ConsoleError(403, "settings_readonly");
    }
    if (!isWritableDescribe(settings, found.descriptor)) {
      throw new ConsoleError(403, "settings_readonly");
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
      storage: this.deps.config.storage,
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
    return await switchPluginModel(
      {
        ctx: this.deps.ctx,
        config: this.deps.config,
        ...(this.deps.logger ? { logger: this.deps.logger } : {}),
      },
      rawBody,
    );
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
