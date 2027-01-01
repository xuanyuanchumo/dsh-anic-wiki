/**
 * 知识包清单与条目校验（纯共享层）：starter / 自定义知识包协议。
 * 职责：校验 pack.json schema、路径、哈希/大小/来源元数据；生成确定性 docId/sourcePath/sourceMeta。
 * 边界：零 Node/DOM 依赖；不读文件系统；不承载知识正文；不访问网络。
 * 失败模式：非法清单返回 {ok:false, reason}；不抛异常。
 * 质量属性：FR-42、SEC-02、SEC-03、MNT-01。
 */
import type { DocumentSourceMeta, PackDocType } from "../contracts/ports";
import { isPackDocType } from "../shared/document-source";
import {
  PACK_ENTRY_MAX_BYTES,
  PACK_MAX_BYTES,
  PACK_MAX_ENTRIES,
  PACK_SCHEMA_VERSION,
} from "../contracts/constants";
import { sha256Hex, utf8ByteLength } from "../core/hash";
import { normalizeKnowledgeBaseId } from "../shared/knowledge-bases";

export interface KnowledgePackEntry {
  path: string;
  title: string;
  category: string;
  sourceUrl: string;
  siteDomain: string;
  capturedAt: string;
  sha256: string;
  bytes: number;
  kbId: string;
  /** 知识类型（可选）：skill 技能 / concept 概念 / reference 参考；缺省视为参考。 */
  docType?: PackDocType;
}

export interface KnowledgePackManifest {
  schemaVersion: number;
  id: string;
  version: string;
  title: string;
  updated: string;
  entries: KnowledgePackEntry[];
  sources: string[];
}

export interface LoadedPackEntry {
  entry: KnowledgePackEntry;
  text: string;
}

export interface LoadedKnowledgePack {
  manifest: KnowledgePackManifest;
  entries: LoadedPackEntry[];
}

export type PackParseResult<T> = { ok: true; value: T } | { ok: false; reason: string };

const PACK_ID_RE = /^[a-z0-9][a-z0-9._-]{2,60}$/;
const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/;
// 路径段：允许 ASCII 字母数字与 CJK 汉字开头，后续允许字母数字、点、下划线、连字符与汉字；
// 禁止斜杠/反斜杠/控制字符/点段，确保中文文件名可用且无路径穿越。
const ENTRY_SEGMENT_RE =
  /^[A-Za-z0-9\u3400-\u4dbf\u4e00-\u9fff][A-Za-z0-9._\-\u3400-\u4dbf\u4e00-\u9fff]{0,80}$/;
const CATEGORY_RE = /^[a-z][a-z0-9-]{1,24}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z)?$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
// eslint-disable-next-line no-control-regex -- 有意匹配需要拒绝的控制字符
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function isObj(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function clean(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen || CONTROL_RE.test(trimmed)) return undefined;
  return trimmed;
}

function safeEntryPath(value: string): boolean {
  if (!value.startsWith("docs/") || !value.endsWith(".md") || value.length > 160) return false;
  if (CONTROL_RE.test(value) || value.includes("\\")) return false;
  const parts = value.split("/");
  if (parts.length < 2 || parts.some((seg) => seg === "" || seg === "." || seg === ".."))
    return false;
  const file = parts[parts.length - 1]!;
  const stem = file.slice(0, -3);
  if (!stem || !ENTRY_SEGMENT_RE.test(stem)) return false;
  for (let i = 1; i < parts.length - 1; i += 1) {
    if (!ENTRY_SEGMENT_RE.test(parts[i]!)) return false;
  }
  return true;
}

function parseEntry(raw: unknown): KnowledgePackEntry | undefined {
  if (!isObj(raw)) return undefined;
  const entryPath = clean(raw.path, 160);
  const title = clean(raw.title, 200);
  const category = clean(raw.category, 25);
  const sourceUrl = clean(raw.sourceUrl, 2048);
  const siteDomain = clean(raw.siteDomain, 253);
  const capturedAt = clean(raw.capturedAt, 40);
  const kbId = normalizeKnowledgeBaseId(clean(raw.kbId, 64) ?? "general");
  const hasDocType = raw.docType !== undefined;
  const docType = hasDocType && isPackDocType(raw.docType) ? raw.docType : undefined;
  if (
    !entryPath ||
    !safeEntryPath(entryPath) ||
    !title ||
    !category ||
    !CATEGORY_RE.test(category) ||
    !sourceUrl ||
    !/^https:\/\//i.test(sourceUrl) ||
    !siteDomain ||
    !capturedAt ||
    !DATE_RE.test(capturedAt) ||
    !kbId ||
    (hasDocType && !docType) ||
    typeof raw.sha256 !== "string" ||
    !SHA256_RE.test(raw.sha256) ||
    typeof raw.bytes !== "number" ||
    !Number.isInteger(raw.bytes) ||
    raw.bytes <= 0 ||
    raw.bytes > PACK_ENTRY_MAX_BYTES
  ) {
    return undefined;
  }
  return {
    path: entryPath,
    title,
    category,
    sourceUrl,
    siteDomain,
    capturedAt,
    sha256: raw.sha256,
    bytes: raw.bytes,
    kbId,
    ...(docType ? { docType } : {}),
  };
}

/** 解析并校验 pack.json；遇到更高 schemaVersion 明确返回 schema_too_new。 */
export function parseKnowledgePackManifest(raw: unknown): PackParseResult<KnowledgePackManifest> {
  if (!isObj(raw)) return { ok: false, reason: "manifest_not_object" };
  if (typeof raw.schemaVersion !== "number" || !Number.isInteger(raw.schemaVersion)) {
    return { ok: false, reason: "schema_invalid" };
  }
  if (raw.schemaVersion > PACK_SCHEMA_VERSION) {
    return { ok: false, reason: "schema_too_new" };
  }
  if (raw.schemaVersion !== PACK_SCHEMA_VERSION) return { ok: false, reason: "schema_unsupported" };
  const id = clean(raw.id, 61);
  const version = clean(raw.version, 40);
  const title = clean(raw.title, 200);
  const updated = clean(raw.updated, 40);
  if (!id || !PACK_ID_RE.test(id)) return { ok: false, reason: "invalid_id" };
  if (!version || !VERSION_RE.test(version)) return { ok: false, reason: "invalid_version" };
  if (!title) return { ok: false, reason: "invalid_title" };
  if (!updated || !DATE_RE.test(updated)) return { ok: false, reason: "invalid_updated" };
  if (
    !Array.isArray(raw.entries) ||
    raw.entries.length === 0 ||
    raw.entries.length > PACK_MAX_ENTRIES
  ) {
    return { ok: false, reason: "invalid_entries" };
  }
  const entries: KnowledgePackEntry[] = [];
  const paths = new Set<string>();
  let totalBytes = 0;
  for (const item of raw.entries) {
    const parsed = parseEntry(item);
    if (!parsed || paths.has(parsed.path)) return { ok: false, reason: "invalid_entry" };
    paths.add(parsed.path);
    totalBytes += parsed.bytes;
    if (totalBytes > PACK_MAX_BYTES) return { ok: false, reason: "pack_too_large" };
    entries.push(parsed);
  }
  const sources: string[] = [];
  if (Array.isArray(raw.sources)) {
    for (const item of raw.sources.slice(0, 128)) {
      const url = clean(item, 2048);
      if (!url || !/^https:\/\//i.test(url)) return { ok: false, reason: "invalid_sources" };
      if (!sources.includes(url)) sources.push(url);
    }
  }
  return {
    ok: true,
    value: { schemaVersion: PACK_SCHEMA_VERSION, id, version, title, updated, entries, sources },
  };
}

/** 确定性文档 ID：sha256("anic-wiki:pack:<packId>:<entryPath>") 前 16 位。 */
export function packEntryDocId(packId: string, entryPath: string): string {
  return sha256Hex(`anic-wiki:pack:${packId}:${entryPath}`).slice(0, 16);
}

export function packEntrySourcePath(packId: string, entryPath: string): string {
  return `pack:${packId}:${entryPath}`;
}

export function packEntrySourceMeta(
  manifest: KnowledgePackManifest,
  entry: KnowledgePackEntry,
): DocumentSourceMeta {
  return {
    packId: manifest.id,
    packVersion: manifest.version,
    packEntryHash: entry.sha256,
    pageTitle: entry.title,
    siteDomain: entry.siteDomain,
    sourceUrl: entry.sourceUrl,
    capturedAt: entry.capturedAt,
    ...(entry.docType ? { packDocType: entry.docType } : {}),
  };
}

/** 校验条目正文与清单 sha256/bytes 一致（宁严勿宽）。 */
export function verifyPackEntryText(
  entry: KnowledgePackEntry,
  text: string,
): PackParseResult<{ text: string; sha256: string; bytes: number }> {
  if (text.length === 0) return { ok: false, reason: "empty_entry" };
  const bytes = utf8ByteLength(text);
  if (bytes > PACK_ENTRY_MAX_BYTES) return { ok: false, reason: "entry_too_large" };
  const sha256 = sha256Hex(text);
  if (bytes !== entry.bytes || sha256 !== entry.sha256) {
    return { ok: false, reason: "entry_hash_mismatch" };
  }
  return { ok: true, value: { text, sha256, bytes } };
}
