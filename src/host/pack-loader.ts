/**
 * 知识包加载与幂等导入：local-dir / release-asset（本地 tar.gz）/ 可选 git 来源。
 * 职责：校验 pack.json 与条目哈希、按确定性 docId 导入证据索引、写 packs.lock.json、坏包降级隔离。
 * 边界：只读知识包来源；不写 Vault/提案；不删除旧文档；不访问网络（git 由注入的物化函数处理）。
 * 失败模式：单包/单篇失败仅记录并计入 failed，不阻断其他包；返回可观测状态由 runtime 标 degraded。
 * 质量属性：FR-42、REL-05、SEC-02、SEC-03、OBS-02。
 */
import type { AnicWikiPackConfig } from "../shared/storage-config";
import { asDomainError } from "../contracts/errors";
import { AW_REPO_SCHEMA_VERSION, PACK_SCHEMA_VERSION } from "../contracts/constants";
import { canonicalJson, sha256Hex } from "../core/hash";
import {
  packEntryDocId,
  packEntrySourceMeta,
  packEntrySourcePath,
  type KnowledgePackManifest,
  type LoadedKnowledgePack,
} from "../knowledge/pack-manifest";
import { loadConfiguredPack, type PackLoaderDeps } from "./pack-source";

export type { PackLoaderDeps } from "./pack-source";

export interface PackStatus {
  id: string;
  version?: string;
  source: AnicWikiPackConfig["source"];
  ok: boolean;
  entries: number;
  imported: number;
  replaced: number;
  unchanged: number;
  failed: number;
  reason?: string;
}

export interface PackImportSummary {
  packs: PackStatus[];
  imported: number;
  replaced: number;
  unchanged: number;
  failed: number;
}

interface PackLockEntry {
  id: string;
  version: string;
  source: string;
  refHash: string;
  manifestSha256: string;
  entries: Array<{ path: string; sha256: string; bytes: number; kbId: string }>;
}

function lockEntryFor(
  pack: AnicWikiPackConfig,
  manifest: KnowledgePackManifest,
  manifestText: string,
): PackLockEntry {
  return {
    id: manifest.id,
    version: manifest.version,
    source: pack.source,
    refHash: sha256Hex(pack.ref).slice(0, 16),
    manifestSha256: sha256Hex(manifestText),
    entries: manifest.entries.map((entry) => ({
      path: entry.path,
      sha256: entry.sha256,
      bytes: entry.bytes,
      kbId: entry.kbId,
    })),
  };
}

/** 导入全部已启用知识包；返回逐包统计并写入 packs.lock.json（失败不阻断其余包）。 */
export async function importKnowledgePacks(
  packs: readonly AnicWikiPackConfig[],
  deps: PackLoaderDeps,
): Promise<PackImportSummary> {
  const statuses: PackStatus[] = [];
  const locks: PackLockEntry[] = [];
  let imported = 0;
  let replaced = 0;
  let unchanged = 0;
  let failed = 0;
  for (const pack of packs) {
    if (!pack.enabled) continue;
    let loaded: LoadedKnowledgePack;
    try {
      loaded = await loadConfiguredPack(pack, deps);
    } catch (err) {
      const code = asDomainError(err).code;
      failed += 1;
      deps.warn?.(
        `anic-wiki: 知识包 ${pack.id} 加载失败（${code}）：${asDomainError(err).message}`,
      );
      statuses.push({
        id: pack.id,
        source: pack.source,
        ok: false,
        entries: 0,
        imported: 0,
        replaced: 0,
        unchanged: 0,
        failed: 1,
        reason: code,
      });
      continue;
    }
    const manifestText = canonicalJson({
      schemaVersion: loaded.manifest.schemaVersion,
      id: loaded.manifest.id,
      version: loaded.manifest.version,
      entries: loaded.manifest.entries,
    });
    locks.push(lockEntryFor(pack, loaded.manifest, manifestText));
    let packImported = 0;
    let packReplaced = 0;
    let packUnchanged = 0;
    let packFailed = 0;
    for (const { entry, text } of loaded.entries) {
      try {
        const sourcePath = packEntrySourcePath(loaded.manifest.id, entry.path);
        const plan = await deps.importer.planSyntheticImport({
          docId: packEntryDocId(loaded.manifest.id, entry.path),
          sourceName: entry.title,
          sourcePath,
          sourceType: "pack",
          sourceMeta: packEntrySourceMeta(loaded.manifest, entry),
          text,
          kbId: entry.kbId,
          replace: true,
        });
        if (plan.kind === "unchanged") {
          packUnchanged += 1;
          continue;
        }
        const result = await deps.importer.executeImport(plan);
        if (result.outcome === "replaced") packReplaced += 1;
        else if (result.outcome === "unchanged") packUnchanged += 1;
        else packImported += 1;
      } catch (err) {
        packFailed += 1;
        deps.warn?.(
          `anic-wiki: 知识包 ${pack.id} 条目 ${entry.path} 导入失败：${asDomainError(err).message}`,
        );
      }
    }
    imported += packImported;
    replaced += packReplaced;
    unchanged += packUnchanged;
    failed += packFailed;
    statuses.push({
      id: loaded.manifest.id,
      version: loaded.manifest.version,
      source: pack.source,
      ok: packFailed === 0,
      entries: loaded.entries.length,
      imported: packImported,
      replaced: packReplaced,
      unchanged: packUnchanged,
      failed: packFailed,
      ...(packFailed > 0 ? { reason: "AW_PACK_IMPORT_PARTIAL" } : {}),
    });
  }
  try {
    await deps.guard.atomicWrite(
      deps.packsLockFile,
      `${canonicalJson({
        schemaVersion: AW_REPO_SCHEMA_VERSION,
        packSchemaVersion: PACK_SCHEMA_VERSION,
        updatedAt: deps.now().toISOString(),
        packs: locks,
      })}\n`,
      { maxBytes: 2 * 1024 * 1024 },
    );
  } catch (err) {
    deps.warn?.(`anic-wiki: packs.lock.json 写入失败：${asDomainError(err).message}`);
  }
  return { packs: statuses, imported, replaced, unchanged, failed };
}
