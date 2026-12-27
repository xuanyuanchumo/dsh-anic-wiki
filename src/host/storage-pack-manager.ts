/**
 * 知识包运行期管理器：加载启用覆盖、导入知识包、停用撤销索引、重新导入与审计事件。
 * 职责：把配置 storage.packs + 运行期覆盖合并为生效集合；按需串行执行受控写并持久化状态/审计。
 * 边界：不修改宿主配置文件；不删除知识包源与快照；仅撤销 pack 来源文档的索引入口；
 *       提交串行队列，避免并发启停交错；失败写审计并抛出稳定 UiOpError。
 * 质量属性：FR-42、FR-59、SEC-02、SEC-03、REL-05、OBS-02。
 */
import type { AnicWikiPackConfig } from "../shared/storage-config";
import type { PacksDto } from "../shared/ops-dto";
import type { ImportService } from "../engines/import-service";
import type { LexicalIndex } from "../contracts/ports";
import { DomainError, asDomainError } from "../contracts/errors";
import type { FileGuard } from "../stores/file-guard";
import { createGitPackMaterializer } from "./pack-git";
import { importKnowledgePacks, type PackImportSummary, type PackStatus } from "./pack-loader";
import {
  appendPackAudit,
  buildPackInfo,
  loadPackOverrides,
  readPackAudit,
  readPackLockVersions,
  savePackOverride,
  type PackAction,
} from "./pack-admin";
import { UiOpError } from "./ops-errors";

export interface StoragePackManagerDeps {
  guard: FileGuard;
  cwd: string;
  packsLockFile: string;
  cacheDir: string;
  getPacks: () => readonly AnicWikiPackConfig[];
  getImporter: () => ImportService | undefined;
  getIndex: () => LexicalIndex | undefined;
  now: () => Date;
  warn: (message: string) => void;
  setDynamic: (key: string, on: boolean) => void;
  getDynamic: () => string[];
}

export interface StoragePackManager {
  importPacks(): Promise<PackImportSummary>;
  snapshot(): Promise<PacksDto>;
  manage(action: PackAction, packId: string): Promise<PacksDto>;
  lastPacks(): PackStatus[];
  /** 读取锁文件覆盖后的运行期启用状态；未配置的 packId 视为未启用。 */
  isPackEnabled(packId: string): Promise<boolean>;
}

export function createStoragePackManager(deps: StoragePackManagerDeps): StoragePackManager {
  const { guard, cwd, packsLockFile, cacheDir, now, warn, setDynamic, getDynamic } = deps;
  let lastPacks: PackStatus[] = [];
  let packOverrides = new Map<string, boolean>();
  let overridesLoaded = false;
  let chain: Promise<unknown> = Promise.resolve();

  const ensureOverrides = async (): Promise<void> => {
    if (overridesLoaded) return;
    try {
      packOverrides = await loadPackOverrides(guard, packsLockFile, deps.getPacks());
    } catch {
      packOverrides = new Map();
    }
    overridesLoaded = true;
  };
  const isEnabled = (pack: AnicWikiPackConfig): boolean =>
    packOverrides.get(pack.id) ?? pack.enabled;

  const importPacksNow = async (): Promise<PackImportSummary> => {
    const importer = deps.getImporter();
    if (!importer) throw new DomainError("AW_DEGRADED", "导入服务尚未初始化", "稍后重试");
    await ensureOverrides();
    const enabled = deps.getPacks().filter((pack) => isEnabled(pack));
    if (enabled.length === 0) {
      lastPacks = [];
      setDynamic("knowledge_pack", false);
      return { packs: [], imported: 0, replaced: 0, unchanged: 0, failed: 0 };
    }
    const summary = await importKnowledgePacks(enabled, {
      importer,
      guard,
      cwd,
      packsLockFile,
      now,
      warn,
      materializeGitPack: createGitPackMaterializer({ cacheDir, guard, warn }),
    });
    lastPacks = summary.packs;
    setDynamic("knowledge_pack", summary.failed > 0);
    return summary;
  };

  /**
   * 受控写统一串行队列：独立 import-packs（工具/启动路径）与 enable/disable/reimport
   * 共用同一把锁，避免并发导入与启停交错导致索引撤销/重建互相踩踏。
   */
  const enqueue = <T>(run: () => Promise<T>): Promise<T> => {
    const next = chain.then(run, run);
    chain = next.catch(() => undefined);
    return next;
  };

  const importPacks = (): Promise<PackImportSummary> => enqueue(importPacksNow);

  const snapshot = async (): Promise<PacksDto> => {
    await ensureOverrides();
    const lockVersions = await readPackLockVersions(guard, packsLockFile);
    const statusById = new Map(lastPacks.map((pack) => [pack.id, pack]));
    const packs = deps
      .getPacks()
      .map((cfg) =>
        buildPackInfo(cfg, statusById.get(cfg.id), isEnabled(cfg), lockVersions.get(cfg.id)),
      );
    return { packs, audit: await readPackAudit(guard, packsLockFile), degraded: getDynamic() };
  };

  const removePackDocuments = async (packId: string): Promise<number> => {
    const index = deps.getIndex();
    if (!index?.deleteDocument) return 0;
    let removed = 0;
    for (const doc of await index.listDocuments()) {
      if (doc.sourceType !== "pack") continue;
      const meta = doc.sourceMeta as { packId?: unknown } | undefined;
      if (!meta || meta.packId !== packId) continue;
      if (await index.deleteDocument(doc.docId)) removed += 1;
    }
    return removed;
  };

  const manageNow = async (action: PackAction, packId: string): Promise<PacksDto> => {
    await ensureOverrides();
    const ts = now().toISOString();
    try {
      const cfg = deps.getPacks().find((pack) => pack.id === packId);
      if (!cfg) {
        throw new UiOpError(
          "pack_not_found",
          "知识包未在 storage.packs 中配置",
          "刷新列表或检查宿主配置",
          404,
        );
      }
      let detail: string;
      if (action === "disable") {
        packOverrides = await savePackOverride(
          guard,
          packsLockFile,
          deps.getPacks(),
          packId,
          false,
          ts,
        );
        const removed = await removePackDocuments(packId);
        lastPacks = lastPacks.filter((pack) => pack.id !== packId);
        setDynamic(
          "knowledge_pack",
          lastPacks.some((pack) => !pack.ok),
        );
        detail = `已停用并从索引移除 ${removed} 篇文档`;
      } else {
        if (action === "reimport" && !isEnabled(cfg)) {
          throw new UiOpError("pack_disabled", "知识包已停用，无法重新导入", "先启用该知识包", 400);
        }
        if (action === "enable") {
          packOverrides = await savePackOverride(
            guard,
            packsLockFile,
            deps.getPacks(),
            packId,
            true,
            ts,
          );
        }
        await importPacksNow();
        const st = lastPacks.find((pack) => pack.id === packId);
        detail = `导入 ${st?.imported ?? 0}，替换 ${st?.replaced ?? 0}，未变 ${st?.unchanged ?? 0}，失败 ${st?.failed ?? 0}`;
      }
      await appendPackAudit(guard, packsLockFile, { ts, action, packId, ok: true, detail });
    } catch (err) {
      const detail = err instanceof UiOpError ? err.code : asDomainError(err).code;
      await appendPackAudit(guard, packsLockFile, { ts, action, packId, ok: false, detail });
      throw err;
    }
    return snapshot();
  };

  const manage = (action: PackAction, packId: string): Promise<PacksDto> => {
    const run = (): Promise<PacksDto> => manageNow(action, packId);
    return enqueue(run);
  };

  return {
    importPacks,
    snapshot,
    manage,
    lastPacks: () => lastPacks,
    isPackEnabled: async (packId: string) => {
      await ensureOverrides();
      const cfg = deps.getPacks().find((pack) => pack.id === packId);
      return cfg ? isEnabled(cfg) : false;
    },
  };
}
