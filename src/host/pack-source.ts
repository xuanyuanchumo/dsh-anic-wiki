/**
 * 知识包来源加载：local-dir、release-asset（tar.gz）与可选 git 物化目录的校验、越界防护与条目读取。
 * 边界：只读且仅允许授权根内路径；不写索引、不写锁文件、不访问网络（git 由注入物化回调处理）。
 * 失败模式：路径越界/清单非法/条目哈希不符抛 DomainError（AW_PACK_INVALID / AW_PACK_SOURCE_DENIED）。
 * 质量属性：FR-42、SEC-02、SEC-03、MNT-01。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import type { AnicWikiPackConfig } from "../shared/storage-config";
import type { ImportService } from "../engines/import-service";
import type { FileGuard } from "../stores/file-guard";
import { DomainError, asDomainError } from "../contracts/errors";
import { PACK_ENTRY_MAX_BYTES, PACK_MAX_BYTES } from "../contracts/constants";
import {
  parseKnowledgePackManifest,
  verifyPackEntryText,
  type LoadedKnowledgePack,
} from "../knowledge/pack-manifest";
import { assertNoSymlinkAncestors } from "./storage-paths";
import { readPackTarGz } from "./pack-tar";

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

export async function loadConfiguredPack(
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
