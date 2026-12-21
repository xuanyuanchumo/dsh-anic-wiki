/**
 * 启动期内置离线知识幂等导入：写入 general 证据索引，供学习阅读与 awiki_search/召回使用。
 * 职责：为每篇种子派生确定性 docId → planSyntheticImport → executeImport；内容变化替换，未变跳过。
 * 边界：不写 Vault 页面/提案（治理审批仍走原通道）；失败逐篇隔离并记录 degraded，不阻塞激活。
 * 质量属性：FR-42、REL-05、SEC-03、OBS-06。
 */
import { sha256Hex } from "../core/hash";
import type { ImportService } from "../engines/import-service";
import { OFFLINE_KNOWLEDGE_SEEDS, type OfflineKnowledgeSeed } from "../knowledge/offline-seeds";
import type { HostLogger } from "./ctx-get";

export interface OfflineSeedStats {
  total: number;
  imported: number;
  replaced: number;
  unchanged: number;
  failed: number;
}

export function offlineSeedDocId(seedId: string): string {
  return sha256Hex(new TextEncoder().encode(`anic-wiki:offline:${seedId}`)).slice(0, 16);
}

export function offlineSeedSourcePath(seed: OfflineKnowledgeSeed): string {
  return `offline:${seed.category}:${seed.id}`;
}

/** 幂等导入全部内置种子；单篇失败不抛异常，返回统计供状态降级判断。 */
export async function seedOfflineKnowledge(deps: {
  importer: Pick<ImportService, "planSyntheticImport" | "executeImport">;
  logger?: HostLogger;
  seeds?: readonly OfflineKnowledgeSeed[];
}): Promise<OfflineSeedStats> {
  const seeds = deps.seeds ?? OFFLINE_KNOWLEDGE_SEEDS;
  const stats: OfflineSeedStats = {
    total: seeds.length,
    imported: 0,
    replaced: 0,
    unchanged: 0,
    failed: 0,
  };
  for (const seed of seeds) {
    try {
      const plan = await deps.importer.planSyntheticImport({
        docId: offlineSeedDocId(seed.id),
        sourceName: seed.title,
        sourcePath: offlineSeedSourcePath(seed),
        sourceType: "offline",
        sourceMeta: {
          sourceUrl: seed.sourceUrl,
          siteDomain: seed.siteDomain,
          pageTitle: seed.title,
          capturedAt: seed.capturedAt,
        },
        text: seed.text,
        kbId: "general",
        replace: true,
      });
      if (plan.kind === "unchanged") {
        stats.unchanged += 1;
        continue;
      }
      const result = await deps.importer.executeImport(plan);
      if (result.outcome === "replaced") stats.replaced += 1;
      else stats.imported += 1;
    } catch (err) {
      stats.failed += 1;
      deps.logger?.warn?.(
        `anic-wiki: 内置离线知识导入失败（${seed.id}）：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return stats;
}
