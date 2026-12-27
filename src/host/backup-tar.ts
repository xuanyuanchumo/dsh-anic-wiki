/**
 * 确定性 tar.gz 归档写入：用于知识备份包，USTAR 头部、排序条目、固定 mtime 与权限。
 * 职责：把受控相对路径与字节内容编码为 gzip 压缩 tar；不读取外部路径、不执行命令。
 * 边界：仅允许规范相对路径；单条目与总大小沿用备份上限；不输出绝对路径。
 * 失败模式：路径非法或超限抛 AW_STORAGE_QUOTA / AW_PATH_DENIED。
 * 质量属性：FR-47、SEC-02、REL-05。
 */
import zlib from "node:zlib";
import { DomainError } from "../contracts/errors";
import { BACKUP_MAX_BYTES, BACKUP_MAX_FILES } from "../contracts/constants";

export interface TarGzEntry {
  path: string;
  data: Uint8Array;
}

const BLOCK = 512;

function safeTarPath(raw: string): string {
  if (!raw || raw.startsWith("/") || raw.includes("\\") || raw.includes("\0")) {
    throw new DomainError("AW_PATH_DENIED", "归档条目路径非法", "仅允许规范相对路径");
  }
  const parts = raw.split("/").filter((seg) => seg.length > 0);
  if (parts.length === 0 || parts.some((seg) => seg === "." || seg === "..")) {
    throw new DomainError("AW_PATH_DENIED", "归档条目路径包含穿越片段", "检查归档条目路径");
  }
  return parts.join("/");
}

/**
 * 写入定长 tar 字段。
 *
 * 关键：USTAR 的 name(100)/prefix(155) 长度上限都是**字节**（`buf.write` 的 len 参数即字节数），
 * 而 JS 的 `string.length` 是 UTF-16 码元数。中文页面名（3 字节/字）会在"码元没超"的情况下
 * 被字节截断——实测 90 个「知」只写入 99 字节、解出 33 字符，且**不抛错**，
 * 导致归档条目名与 manifest 记录不一致、按清单恢复时找不到文件（TAR-1）。
 *
 * 因此这里一律按 UTF-8 字节判断：超限直接抛错（宁可失败也不产出损坏归档）。
 */
function writeText(buf: Buffer, offset: number, len: number, text: string): void {
  const bytes = Buffer.from(text, "utf8");
  if (bytes.byteLength > len) {
    throw new DomainError(
      "AW_PATH_DENIED",
      "归档条目路径超出 tar 字段字节上限",
      "缩短目录或文件名（中文按 UTF-8 3 字节/字计算）",
    );
  }
  bytes.copy(buf, offset);
}

function writeOctal(buf: Buffer, offset: number, len: number, value: number): void {
  const octal = Math.max(0, Math.floor(value)).toString(8);
  if (octal.length > len - 1) {
    throw new DomainError("AW_STORAGE_QUOTA", "归档条目大小超出 tar 字段上限", "拆分备份内容");
  }
  writeText(buf, offset, len, `${octal.padStart(len - 1, "0")}\0`);
}

/** USTAR 字段字节上限。 */
const NAME_MAX_BYTES = 100;
const PREFIX_MAX_BYTES = 155;

/**
 * 按 USTAR 规则拆分路径：整体能放进 name 就不拆；否则在最后一个 `/` 处拆成 prefix + name。
 * 判限一律用字节，且拆分点按**字面索引**切（`/` 是 ASCII，不会落在多字节字符中间）。
 */
function splitName(rel: string): { name: string; prefix: string } {
  if (Buffer.byteLength(rel, "utf8") <= NAME_MAX_BYTES) return { name: rel, prefix: "" };
  const cut = rel.lastIndexOf("/");
  if (cut <= 0) {
    throw new DomainError("AW_PATH_DENIED", "归档条目路径过长", "缩短目录或文件名");
  }
  const prefix = rel.slice(0, cut);
  const name = rel.slice(cut + 1);
  if (
    Buffer.byteLength(prefix, "utf8") > PREFIX_MAX_BYTES ||
    Buffer.byteLength(name, "utf8") > NAME_MAX_BYTES
  ) {
    throw new DomainError(
      "AW_PATH_DENIED",
      "归档条目路径过长",
      "缩短目录或文件名（中文按 UTF-8 3 字节/字计算）",
    );
  }
  return { name, prefix };
}

function headerFor(entry: TarGzEntry, mtimeSeconds: number): Buffer {
  const rel = safeTarPath(entry.path);
  const { name, prefix } = splitName(rel);
  const header = Buffer.alloc(BLOCK, 0);
  writeText(header, 0, 100, name);
  writeOctal(header, 100, 8, 0o644);
  writeOctal(header, 108, 8, 0);
  writeOctal(header, 116, 8, 0);
  writeOctal(header, 124, 12, entry.data.byteLength);
  writeOctal(header, 136, 12, Math.max(0, Math.floor(mtimeSeconds)));
  header.fill(0x20, 148, 156);
  header[156] = 0x30;
  writeText(header, 257, 6, "ustar");
  writeText(header, 263, 2, "00");
  writeText(header, 345, 155, prefix);
  let checksum = 0;
  for (const byte of header) checksum += byte;
  writeText(header, 148, 8, `${checksum.toString(8).padStart(6, "0")}\0 `);
  return header;
}

/** 生成确定性 tar.gz：条目按路径排序，mtime 固定，重复输入产生相同字节。 */
export function buildTarGz(entries: readonly TarGzEntry[], mtimeSeconds = 0): Buffer {
  if (entries.length > BACKUP_MAX_FILES + 1) {
    throw new DomainError("AW_STORAGE_QUOTA", "归档条目数量超过上限", "拆分备份内容");
  }
  const sorted = [...entries].sort((a, b) => a.path.localeCompare(b.path));
  const seen = new Set<string>();
  const chunks: Buffer[] = [];
  let total = 0;
  for (const entry of sorted) {
    const rel = safeTarPath(entry.path);
    if (seen.has(rel)) {
      throw new DomainError("AW_BAD_REQUEST", "归档包含重复路径", "检查归档条目");
    }
    seen.add(rel);
    total += entry.data.byteLength;
    if (total > BACKUP_MAX_BYTES) {
      throw new DomainError("AW_STORAGE_QUOTA", "备份内容超过 128 MiB 上限", "清理体积后重试");
    }
    const data = Buffer.from(entry.data);
    chunks.push(headerFor(entry, mtimeSeconds));
    chunks.push(data);
    const pad = (BLOCK - (data.byteLength % BLOCK)) % BLOCK;
    if (pad > 0) chunks.push(Buffer.alloc(pad, 0));
  }
  chunks.push(Buffer.alloc(BLOCK * 2, 0));
  return zlib.gzipSync(Buffer.concat(chunks), { level: 9 });
}
