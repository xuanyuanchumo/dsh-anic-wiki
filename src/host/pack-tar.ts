/**
 * 本地 release-asset 知识包读取：安全解析 .tar.gz（仅普通文件、大小上限、拒绝穿越/链接/特殊设备）。
 * 职责：把 tar.gz 中的 pack.json 与 docs/*.md 读入内存映射，不落盘、不执行任何外部命令。
 * 边界：仅接受 gzip 压缩 tar；最多 32 MiB 解压、64 个条目；不读取符号链接/硬链接/绝对路径。
 * 失败模式：格式非法、超限、路径穿越抛 DomainError（AW_PACK_INVALID）；不泄漏绝对路径。
 * 质量属性：FR-42、SEC-02、SEC-03、REL-05。
 */
import zlib from "node:zlib";
import { DomainError } from "../contracts/errors";
import { PACK_ENTRY_MAX_BYTES, PACK_MAX_BYTES, PACK_MAX_ENTRIES } from "../contracts/constants";

function invalid(message: string): DomainError {
  return new DomainError(
    "AW_PACK_INVALID",
    message,
    "检查知识包 tar.gz 是否完整、仅包含 pack.json 与 docs/*.md",
  );
}

function readString(buf: Buffer, start: number, len: number): string {
  const slice = buf.subarray(start, start + len);
  const end = slice.indexOf(0);
  return slice
    .subarray(0, end === -1 ? slice.length : end)
    .toString("utf8")
    .trim();
}

function parseOctal(buf: Buffer, start: number, len: number): number {
  const text = buf
    .subarray(start, start + len)
    .toString("ascii")
    .replace(/\0/g, "")
    .trim();
  if (!/^[0-7]+$/.test(text)) throw invalid("tar 条目大小字段非法");
  return parseInt(text, 8);
}

function normalizeTarPath(raw: string): string {
  if (!raw || raw.startsWith("/") || raw.includes("\\") || raw.includes("\0")) {
    throw invalid("tar 条目路径非法");
  }
  const parts = raw
    .replace(/^\.\//, "")
    .split("/")
    .filter((seg) => seg.length > 0);
  if (parts.some((seg) => seg === "." || seg === "..") || parts.length === 0) {
    throw invalid("tar 条目路径包含穿越片段");
  }
  return parts.join("/");
}

/** 从 tar.gz 字节解析出相对路径到 UTF-8 文本的映射（剥离可选顶层目录）。 */
export function readPackTarGz(gz: Uint8Array): Map<string, string> {
  let tar: Buffer;
  try {
    tar = zlib.gunzipSync(Buffer.from(gz), { maxOutputLength: PACK_MAX_BYTES });
  } catch {
    throw invalid("知识包不是有效的 gzip tar 归档或解压后超过上限");
  }
  const all = new Map<string, string>();
  let offset = 0;
  let totalBytes = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((b) => b === 0)) break;
    const name = readString(header, 0, 100);
    const prefix = readString(header, 345, 155);
    const rawPath = prefix ? `${prefix}/${name}` : name;
    const type = String.fromCharCode(header[156] ?? 0);
    const size = parseOctal(header, 124, 12);
    const dataStart = offset + 512;
    const dataEnd = dataStart + size;
    if (size < 0 || size > PACK_MAX_BYTES || dataEnd > tar.length) throw invalid("tar 条目越界");
    offset = dataStart + Math.ceil(size / 512) * 512;
    if (type === "5") continue;
    if (type !== "0" && type !== "\0") throw invalid("知识包仅允许普通文件条目");
    const rel = normalizeTarPath(rawPath);
    const data = tar.subarray(dataStart, dataEnd);
    totalBytes += data.length;
    if (totalBytes > PACK_MAX_BYTES) throw invalid("知识包解压内容超过上限");
    if (!rel.endsWith("pack.json") && !rel.includes("/docs/") && !rel.startsWith("docs/")) continue;
    if (all.size >= PACK_MAX_ENTRIES + 1) throw invalid("知识包条目数量超过上限");
    all.set(rel, data.toString("utf8"));
  }
  if (all.size === 0) throw invalid("知识包为空或缺少 pack.json/docs");
  const manifestKey = [...all.keys()].find((k) => k === "pack.json" || k.endsWith("/pack.json"));
  if (!manifestKey) throw invalid("知识包缺少 pack.json");
  const topPrefix = manifestKey.slice(0, manifestKey.length - "pack.json".length);
  const result = new Map<string, string>();
  for (const [key, value] of all) {
    if (topPrefix && !key.startsWith(topPrefix)) continue;
    const rel = topPrefix ? key.slice(topPrefix.length) : key;
    if (rel === "pack.json") {
      result.set(rel, value);
      continue;
    }
    if (!rel.startsWith("docs/")) continue;
    if (Buffer.byteLength(value, "utf8") > PACK_ENTRY_MAX_BYTES)
      throw invalid("知识包单篇超过上限");
    result.set(rel, value);
  }
  return result;
}
