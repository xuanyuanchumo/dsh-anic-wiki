/**
 * 状态视图装配：汇总能力探测、索引计数、Vault/提案、观测配置、最近召回与降级列表。
 * 职责：产出 StatusDto 供 awiki_status、/awiki-status 与只读 UI API 共用同一数据源。
 * 边界：不暴露本地路径；计数失败按 0 处理；只读。
 * 失败模式：任一底层计数异常回退 0，不抛错。
 * 质量属性：FR-04、OBS-02、COMPAT-02、SEC-06。
 */
import type { AnicWikiConfig } from "../config";
import type { LexicalIndex, ProposalStoreLike, WikiStoreLike } from "./status-types";
import type { RecallEngine } from "../engines/recall";
import type { StatusDto, StorageStatusDto } from "../shared/dto";
import {
  BUILTIN_KNOWLEDGE_BASES,
  buildKnowledgeBaseSummaries,
  DEFAULT_KB_ID,
  documentKnowledgeBaseId,
  normalizeKnowledgeBaseId,
  pageKnowledgeBaseId,
  type KnowledgeBaseDescriptor,
} from "../shared/knowledge-bases";
import { PLUGIN_VERSION } from "../version";
import type { HostProbeResult } from "./host-probe";

export interface StatusDeps {
  probe: HostProbeResult;
  config: AnicWikiConfig;
  degraded: () => string[];
  index: LexicalIndex;
  wiki: WikiStoreLike;
  proposals: ProposalStoreLike;
  recall: Pick<RecallEngine, "listTraces">;
  ui: () => { enabled: boolean; reason: string };
  hostVersion: () => string;
  tools?: () => { registered: number; failed: number };
  /** 当前知识库注册表（来自 volatile 配置）；缺省回退内置三类。 */
  knowledgeBases?: () => readonly KnowledgeBaseDescriptor[];
  /** 存储运行期状态（v0.4）；旧调用方可缺省。 */
  storage?: () => Promise<StorageStatusDto>;
  /** 事件接线实况（ANIC-69）；旧调用方/旧测试可缺省。 */
  wiring?: () => StatusDto["wiring"];
}

export function createStatusProvider(deps: StatusDeps): () => Promise<StatusDto> {
  const { probe, config, degraded, index, wiki, proposals, recall } = deps;
  return async () => {
    const [docList, chunks, pageList, pending, storage] = await Promise.all([
      index.listDocuments().catch(() => []),
      index.chunkCount().catch(() => 0),
      wiki.listPages().catch(() => [] as unknown[]),
      proposals.pendingCount().catch(() => 0),
      deps.storage ? deps.storage().catch(() => undefined) : Promise.resolve(undefined),
    ]);
    const documentCounts: Record<string, number> = {};
    for (const doc of docList) {
      const kb = documentKnowledgeBaseId(doc);
      documentCounts[kb] = (documentCounts[kb] ?? 0) + 1;
    }
    const pageCounts: Record<string, number> = {};
    for (const page of pageList) {
      const record = page as { type?: unknown; kbId?: unknown };
      const kb = pageKnowledgeBaseId({
        type: typeof record.type === "string" ? record.type : "other",
        ...(typeof record.kbId === "string" ? { kbId: record.kbId } : {}),
      });
      pageCounts[kb] = (pageCounts[kb] ?? 0) + 1;
    }
    const documents = docList.length;
    const pages = pageList.length;
    let kbDescriptors: readonly KnowledgeBaseDescriptor[] = BUILTIN_KNOWLEDGE_BASES;
    try {
      const fromDeps = deps.knowledgeBases?.();
      if (fromDeps && fromDeps.length > 0) kbDescriptors = fromDeps;
    } catch {
      /* 注册表异常回退内置三类 */
    }
    const knowledgeBases = buildKnowledgeBaseSummaries(kbDescriptors, documentCounts, pageCounts);
    const knownIds = new Set(kbDescriptors.map((kb) => kb.id));
    const configuredDefault = normalizeKnowledgeBaseId(config.knowledgeBases.defaultWrite);
    const defaultWrite =
      configuredDefault && knownIds.has(configuredDefault) ? configuredDefault : DEFAULT_KB_ID;
    const recallScope: string[] = [];
    for (const rawId of config.knowledgeBases.recallScope ?? []) {
      const id = normalizeKnowledgeBaseId(rawId);
      if (id && knownIds.has(id) && !recallScope.includes(id)) recallScope.push(id);
    }
    const lastRecall = recall.listTraces(1)[0] ?? null;
    const deg = Array.from(new Set(degraded()));
    const ui = deps.ui();
    let wiring: StatusDto["wiring"];
    try {
      wiring = deps.wiring?.();
    } catch {
      wiring = undefined;
    }
    return {
      version: PLUGIN_VERSION,
      host: {
        version: deps.hostVersion(),
        caps: {
          available: probe.available,
          total: probe.total,
          missing: [...probe.missing],
        },
        degraded: [...deg],
        assumed: Object.entries(probe.assumed)
          .filter(([, on]) => on)
          .map(([name]) => name),
      },
      evidence: {
        backend: index.kind === "sqlite-fts5" ? "sqlite-fts5" : "memory",
        documents,
        chunks,
      },
      compilation: {
        vault: wiki.kind === "fs" ? "fs" : "memory",
        pages,
        proposalsPending: pending,
      },
      observability: {
        enabled: config.observability.enabled,
        retentionDays: config.observability.retentionDays,
      },
      tools: deps.tools?.() ?? { registered: 0, failed: 0 },
      lastRecall,
      degraded: deg,
      ui: { enabled: ui.enabled, reason: ui.reason },
      knowledgeBases,
      knowledgeBaseConfig: { defaultWrite, recallScope },
      ...(storage ? { storage } : {}),
      ...(wiring ? { wiring } : {}),
    };
  };
}
