/**
 * 知识包加载与幂等导入：local-dir / release-asset（本地 tar.gz）/ 可选 git 来源。
 * 职责：校验 pack.json 与条目哈希、按确定性 docId 导入证据索引、写 packs.lock.json、坏包降级隔离。
 * 边界：只读知识包来源；不写 Vault/提案；不删除旧文档；不访问网络（git 由注入的物化函数处理）。
 * 失败模式：单包/单篇失败仅记录并计入 failed，不阻断其他包；返回可观测状态由 runtime 标 degraded。
 * 质量属性：FR-42、REL-05、SEC-02、SEC-03、OBS-02。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import type { AnicWikiPackConfig } from "../shared/storage-config";
import type { ImportService } from "../engines/import-service";
import type { FileGuard } from "../stores/file-guard";
import { DomainError, asDomainError } from "../contracts/errors";
import {
  AW_REPO_SCHEMA_VERSION,
  PACK_ENTRY_MAX_BYTES,
  PACK_MAX_BYTES,
  PACK_SCHEMA_VERSION,
} from "../contracts/constants";
import { canonicalJson, sha256Hex } from "../core/hash";
import {
  packEntryDocId,
  packEntrySourceMeta,
  packEntrySourcePath,
  parseKnowledgePackManifest,
  verifyPackEntryText,
  type KnowledgePackManifest,
  type LoadedKnowledgePack,
} from "../knowledge/pack-manifest";
import { assertNoSymlinkAncestors } from "./storage-paths";
import { readPackTarGz } from "./pack-tar";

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

export interface PackLoaderDeps {
  importer: Pick<ImportService, "planSyntheticImport" | "executeImport">;
  guard: FileGuard;
  cwd: string;
  packsLockFile: string;
  now: () => Date;
  warn?: (message: string) => void;
  /** 可选 git 知识包物化回调：返回本地目录；缺省时 git 来源降级为 unsupported_source。 */
  materializeGitPack?: (pack: AnicWikiPackConfig) => Promise<string>;
}

function packError(reason: string, message = "知识包校验失败"): DomainError {
  return new DomainError("AW_PACK_INVALID", message, `检查 pack.json 与条目完整性（${reason}）`);
}

function normalizeTarGzText(text: string): string {
  return text.replace(/\r\n/g, "\n").replace(/\uFEFF/g, "");
}

function loadPackFromFiles(files: Map<string, string>, expectedId: string): LoadedKnowledgePack {
  const manifestText = files.get("pack.json");
  if (manifestText === undefined) throw packError("missing_manifest", "知识包缺少 pack.json");
  let manifestRaw: unknown;
  try {
    manifestRaw = JSON.parse(manifestText);
  } catch {
    throw packError("manifest_json");
  }
  const parsed = parseKnowledgePackManifest(manifestRaw);
  if (!parsed.ok) throw packError(parsed.reason);
  if (parsed.value.id !== expectedId) throw packError("id_mismatch", "知识包 ID 与配置不一致");
  const entries = [];
  for (const entry of parsed.value.entries) {
    const raw = files.get(entry.path);
    if (raw === undefined) throw packError("missing_entry", `知识包缺少条目 ${entry.path}`);
    const verified = verifyPackEntryText(entry, normalizeTarGzText(raw));
    if (!verified.ok) throw packError(verified.reason, `知识包条目校验失败：${entry.path}`);
    entries.push({ entry, text: verified.value.text });
  }
  return { manifest: parsed.value, entries };
}

async function resolvePackDir(
  ref: string,
  deps: Pick<PackLoaderDeps, "guard" | "cwd">,
): Promise<string> {
  const dir = path.resolve(deps.cwd, ref);
  await assertNoSymlinkAncestors(dir);
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(dir);
  } catch {
    throw new DomainError("AW_NOT_FOUND", "知识包本地目录不存在", "检查 storage.packs[].ref");
  }
  if (!stat.isDirectory()) throw packError("not_directory", "知识包 ref 不是目录");
  if (!deps.guard.roots.some((root) => deps.guard.isInside(dir, root))) {
    throw new DomainError(
      "AW_PACK_SOURCE_DENIED",
      "知识包本地目录不在授权根内",
      "将知识包放在 DSH_HOME、工作区或数据根内，或使用 git/release 来源",
    );
  }
  return dir;
}

async function loadPackFromDir(
  dir: string,
  guard: FileGuard,
  expectedId: string,
): Promise<LoadedKnowledgePack> {
  const manifestPath = path.join(dir, "pack.json");
  const realDir = await fs.realpath(dir);
  const manifestText = await guard.readTextIfExists(manifestPath, { maxBytes: 512 * 1024 });
  if (manifestText === undefined) throw packError("missing_manifest", "知识包缺少 pack.json");
  let manifestRaw: unknown;
  try {
    manifestRaw = JSON.parse(manifestText);
  } catch {
    throw packError("manifest_json");
  }
  const parsed = parseKnowledgePackManifest(manifestRaw);
  if (!parsed.ok) throw packError(parsed.reason);
  if (parsed.value.id !== expectedId) throw packError("id_mismatch", "知识包 ID 与配置不一致");
  const entries = [];
  for (const entry of parsed.value.entries) {
    const entryPath = path.resolve(dir, entry.path);
    if (!guard.isInside(entryPath, dir)) throw packError("entry_outside");
    const resolved = await guard.resolveReadable(entryPath, { maxBytes: PACK_ENTRY_MAX_BYTES });
    // 目录内中间段若是符号链接，realPath 可落到打包目录之外（哪怕仍在全局可读根内），
    // 必须按真实路径重新限制在知识包目录内，避免知识包越界读取同根其他文件。
    if (!guard.isInside(resolved.realPath, realDir)) throw packError("entry_outside");
    const text = await fs.readFile(resolved.realPath, "utf8");
    const verified = verifyPackEntryText(entry, normalizeTarGzText(text));
    if (!verified.ok) throw packError(verified.reason, `知识包条目校验失败：${entry.path}`);
    entries.push({ entry, text: verified.value.text });
  }
  return { manifest: parsed.value, entries };
}

async function loadPackFromTarGz(
  ref: string,
  deps: Pick<PackLoaderDeps, "guard" | "cwd">,
  expectedId: string,
): Promise<LoadedKnowledgePack> {
  const file = path.resolve(deps.cwd, ref);
  await assertNoSymlinkAncestors(file);
  // 安全约束（PATH-1，ANIC-69）：知识包 ref 必须已位于某个授权根内。
  // 旧实现会把"包含该文件的父目录"addRoot —— 配置 ref 为任意绝对路径
  // （如 C:\Windows\System32\drivers\etc\x.tar.gz）即可把该目录升级为全局可读根，
  // 造成持久化的读权限放大。现改为越界直接拒绝，由用户把包放到数据根/工作区内。
  if (!deps.guard.roots.some((root) => deps.guard.isInside(file, root))) {
    throw new DomainError(
      "AW_PACK_SOURCE_DENIED",
      "知识包路径不在授权目录内，已拒绝读取",
      "把知识包放在数据根、缓存目录或当前工作区内（必要时调整 storage.packs[].ref）",
    );
  }
  let resolved: Awaited<ReturnType<FileGuard["resolveReadable"]>>;
  try {
    resolved = await deps.guard.resolveReadable(file, { maxBytes: PACK_MAX_BYTES });
  } catch (err) {
    throw asDomainError(err);
  }
  const gz = await fs.readFile(resolved.realPath);
  return loadPackFromFiles(readPackTarGz(gz), expectedId);
}

async function verifyManifestId(
  materializedDir: string,
  guard: FileGuard,
  expectedId: string,
): Promise<string> {
  const manifestText = await guard.readTextIfExists(path.join(materializedDir, "pack.json"), {
    maxBytes: 512 * 1024,
  });
  if (manifestText === undefined) throw packError("missing_manifest", "知识包缺少 pack.json");
  let raw: unknown;
  try {
    raw = JSON.parse(manifestText);
  } catch {
    throw packError("manifest_json");
  }
  const parsed = parseKnowledgePackManifest(raw);
  if (!parsed.ok) throw packError(parsed.reason);
  if (parsed.value.id !== expectedId) throw packError("id_mismatch", "知识包 ID 与配置不一致");
  return materializedDir;
}

async function loadConfiguredPack(
  pack: AnicWikiPackConfig,
  deps: PackLoaderDeps,
): Promise<LoadedKnowledgePack> {
  if (pack.source === "local-dir") {
    const dir = await resolvePackDir(pack.ref, deps);
    return loadPackFromDir(dir, deps.guard, pack.id);
  }
  if (pack.source === "release-asset") {
    return loadPackFromTarGz(pack.ref, deps, pack.id);
  }
  if (!deps.materializeGitPack) throw packError("unsupported_source", "git 知识包来源当前不可用");
  const dir = path.resolve(await deps.materializeGitPack(pack));
  await assertNoSymlinkAncestors(dir);
  // 物化目录也必须落在既有授权根内（PATH-1 同类约束）：不允许物化路径反向扩大可读根。
  if (!deps.guard.roots.some((root) => deps.guard.isInside(dir, root))) {
    throw new DomainError(
      "AW_PACK_SOURCE_DENIED",
      "git 知识包物化目录不在授权根内，已拒绝读取",
      "将知识包物化在数据根或缓存目录内后重试",
    );
  }
  await verifyManifestId(dir, deps.guard, pack.id);
  return loadPackFromDir(dir, deps.guard, pack.id);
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
