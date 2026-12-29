/**
 * 设置页安全配置投影：从生效配置与知识库注册表构建可序列化 SettingsConfigDto。
 * 边界：纯函数、零 Node/DOM 依赖；不访问宿主服务、不包含密钥。
 * 质量属性：FR-28、SEC-01/03、EXT-01、MNT-01。
 */
import type { AnicWikiConfig } from "../contracts/config";
import type { SettingsConfigDto } from "./dto";
import { normalizeKnowledgeBaseId, type KnowledgeBaseDescriptor } from "./knowledge-bases";
import { projectStorageSettings } from "./settings-storage-patch";

export function buildSettingsConfigDto(
  cfg: AnicWikiConfig,
  descriptors: readonly KnowledgeBaseDescriptor[],
): SettingsConfigDto {
  const known = new Set(descriptors.map((kb) => kb.id));
  const requested = normalizeKnowledgeBaseId(cfg.knowledgeBases.defaultWrite);
  const defaultWrite = requested && known.has(requested) ? requested : "general";
  const recallScope: string[] = [];
  for (const rawId of cfg.knowledgeBases.recallScope ?? []) {
    const id = normalizeKnowledgeBaseId(rawId);
    if (id && known.has(id) && !recallScope.includes(id)) recallScope.push(id);
  }
  return {
    model: {
      mode: cfg.model.mode,
      ...(cfg.model.mode === "custom"
        ? {
            provider: cfg.model.provider,
            model: cfg.model.model,
            ...(cfg.model.reasoningEffort ? { reasoningEffort: cfg.model.reasoningEffort } : {}),
          }
        : {}),
    },
    knowledgeBases: {
      defaultWrite,
      recallScope,
      items: descriptors.map((kb) => ({
        id: kb.id,
        kind: kb.kind,
        label: kb.label,
        description: kb.description,
        builtin: kb.builtin,
        captureMode: kb.captureMode,
      })),
    },
    compilation: {
      autoCaptureMode: cfg.compilation.autoCapture.mode,
      llmEnabled: cfg.compilation.llm.enabled,
    },
    recall: {
      enabled: cfg.recall.enabled,
      route: cfg.recall.route,
      deadlineMs: cfg.recall.deadlineMs,
      maxTokens: cfg.recall.maxTokens,
      evidenceMaxTokens: cfg.recall.evidenceMaxTokens,
      wikiMaxTokens: cfg.recall.wikiMaxTokens,
      topK: cfg.recall.topK,
      wikiTopK: cfg.recall.wikiTopK,
      snapshotMaxTokens: cfg.recall.snapshotMaxTokens,
    },
    governance: {
      approvalRequired: cfg.governance.approvalRequired,
      proposalRetentionDays: cfg.governance.proposalRetentionDays,
      proposalMaxCount: cfg.governance.proposalMaxCount,
    },
    observability: {
      enabled: cfg.observability.enabled,
      retentionDays: cfg.observability.retentionDays,
    },
    audit: { sessionRecords: cfg.audit.sessionRecords },
    ui: {
      enabled: cfg.ui.enabled,
      routePrefix: cfg.ui.routePrefix,
      maxSearchResults: cfg.ui.maxSearchResults,
      refreshIntervalMs: cfg.ui.refreshIntervalMs,
    },
    evidence: {
      maxSourceBytes: cfg.evidence.maxSourceBytes,
      vectorEnabled: cfg.evidence.vector.enabled,
    },
    compat: { legacyToolNames: cfg.compat.legacyToolNames },
    storage: projectStorageSettings(cfg.storage),
  };
}
