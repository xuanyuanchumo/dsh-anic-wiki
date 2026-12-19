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
import type { StatusDto } from "../shared/dto";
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
}

export function createStatusProvider(deps: StatusDeps): () => Promise<StatusDto> {
  const { probe, config, degraded, index, wiki, proposals, recall } = deps;
  return async () => {
    const [documents, chunks, pages, pending] = await Promise.all([
      index.documentCount().catch(() => 0),
      index.chunkCount().catch(() => 0),
      wiki
        .listPages()
        .then((p) => p.length)
        .catch(() => 0),
      proposals.pendingCount().catch(() => 0),
    ]);
    const lastRecall = recall.listTraces(1)[0] ?? null;
    const deg = Array.from(new Set(degraded()));
    const ui = deps.ui();
    return {
      version: PLUGIN_VERSION,
      host: {
        version: deps.hostVersion(),
        caps: { available: probe.available, total: probe.total, missing: [...probe.missing] },
        degraded: [...deg],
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
    };
  };
}
