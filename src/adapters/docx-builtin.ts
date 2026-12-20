/**
 * 纯 Node DOCX 文本提取器（ZIP + WordprocessingML，零外部依赖）。
 * 职责：读取 word/document.xml，按段落把 w:t 文本规范化为纯文本。
 * 边界：只支持存储/Deflate 压缩的普通 ZIP，不支持加密/ZIP64/宏与嵌入对象；不解析页眉页脚/批注；
 *   声明解压体积与 XML 体积均有上限，防止压缩炸弹。
 * 失败模式：文件缺失/格式损坏/不支持压缩 → {ok:false, reason}，不抛出。
 * 质量属性：FR-01、SEC-02、COMPAT-02、EXT-03。
 */
import { readFile } from "node:fs/promises";
import { inflateRawSync } from "node:zlib";
import type { DocumentExtractResult } from "../contracts/ports";

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const MAX_XML_BYTES = 32 * 1024 * 1024;
const MAX_ENTRIES = 4096;
const TARGET = "word/document.xml";

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

function findEocd(buf: Buffer): number {
  const start = Math.max(0, buf.length - 65_557);
  for (let i = buf.length - 22; i >= start; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) return i;
  }
  return -1;
}

function readCentral(buf: Buffer): ZipEntry[] | null {
  const eocd = findEocd(buf);
  if (eocd < 0) return null;
  const count = buf.readUInt16LE(eocd + 10);
  if (count > MAX_ENTRIES) return null;
  if (count === 0) return [];
  let off = buf.readUInt32LE(eocd + 16);
  const out: ZipEntry[] = [];
  for (let i = 0; i < count; i++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== CENTRAL_SIG) break;
    const method = buf.readUInt16LE(off + 10);
    const compressedSize = buf.readUInt32LE(off + 20);
    const uncompressedSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const localOffset = buf.readUInt32LE(off + 42);
    if (off + 46 + nameLen > buf.length) break;
    const name = buf.subarray(off + 46, off + 46 + nameLen).toString("utf8");
    out.push({ name, method, compressedSize, uncompressedSize, localOffset });
    off += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

function readEntry(buf: Buffer, entry: ZipEntry): Buffer | null {
  if (entry.compressedSize === 0 || entry.uncompressedSize > MAX_XML_BYTES) return null;
  const off = entry.localOffset;
  if (off + 30 > buf.length || buf.readUInt32LE(off) !== LOCAL_SIG) return null;
  const nameLen = buf.readUInt16LE(off + 26);
  const extraLen = buf.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataStart < 0 || dataEnd > buf.length) return null;
  const raw = buf.subarray(dataStart, dataEnd);
  try {
    if (entry.method === 0) return raw.length > MAX_XML_BYTES ? null : raw;
    if (entry.method === 8) {
      return inflateRawSync(raw, { maxOutputLength: MAX_XML_BYTES });
    }
  } catch {
    return null;
  }
  return null;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const n = Number.parseInt(hex, 16);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const n = Number.parseInt(dec, 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
    })
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

/** 从 WordprocessingML 提取可读纯文本；保留段落换行与制表符，折叠多余空行。 */
export function wordXmlToText(xml: string): string {
  const token =
    /<w:p(?:\s[^>]*)?>|<\/w:p>|<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab(?:\s[^>]*)?\/>|<w:br(?:\s[^>]*)?\/>/g;
  const out: string[] = [];
  for (const m of xml.matchAll(token)) {
    const whole = m[0];
    if (whole.startsWith("<w:p")) continue;
    if (whole === "</w:p>") {
      out.push("\n");
    } else if (whole.startsWith("<w:tab")) {
      out.push("\t");
    } else if (whole.startsWith("<w:br")) {
      out.push("\n");
    } else {
      const inner = m[1] ?? "";
      out.push(decodeEntities(inner.replace(/<[^>]+>/g, "")));
    }
  }
  return out
    .join("")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** 提取单个段落内部的文本（不含段落级换行），保留制表符与软换行。 */
function paragraphText(inner: string): string {
  const token = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:tab(?:\s[^>]*)?\/>|<w:br(?:\s[^>]*)?\/>/g;
  const out: string[] = [];
  for (const m of inner.matchAll(token)) {
    const whole = m[0];
    if (whole.startsWith("<w:tab")) out.push("\t");
    else if (whole.startsWith("<w:br")) out.push("\n");
    else out.push(decodeEntities((m[1] ?? "").replace(/<[^>]+>/g, "")));
  }
  return out
    .join("")
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .join("\n")
    .trim();
}

/** 识别 Word 内置 Heading1–Heading6 样式或大纲级别（真实样式映射仍由宿主/转换器决定）。 */
function detectHeadingLevel(inner: string): number {
  const style = /<w:pStyle\b[^>]*\bw:val="([^"]+)"/i.exec(inner)?.[1] ?? "";
  const normalized = style.trim().toLowerCase().replace(/\s+/g, " ");
  const heading = /^heading\s*([1-6])$/.exec(normalized);
  if (heading) return Number.parseInt(heading[1] ?? "0", 10);
  const outline = /<w:outlineLvl\b[^>]*\bw:val="([0-5])"/i.exec(inner)?.[1];
  return outline !== undefined ? Number.parseInt(outline, 10) + 1 : 0;
}

/** 把 WordprocessingML 段落转为 Markdown 结构文本：保留 Heading 样式为 ATX 标题，普通段落保持纯文本。 */
export function wordXmlToStructuredText(xml: string): string {
  const paragraphRe = /<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>|<w:p(?:\s[^>]*)?\/>/g;
  const paragraphs: string[] = [];
  for (const match of xml.matchAll(paragraphRe)) {
    const inner = match[1] ?? "";
    if (!inner) continue;
    const text = paragraphText(inner);
    if (!text) continue;
    const level = detectHeadingLevel(inner);
    paragraphs.push(level > 0 ? `${"#".repeat(level)} ${text.replace(/\n+/g, " ")}` : text);
  }
  return paragraphs.join("\n");
}

export async function extractDocxBuiltin(realPath: string): Promise<DocumentExtractResult> {
  let buf: Buffer;
  try {
    buf = await readFile(realPath);
  } catch {
    return { ok: false, reason: "docx_builtin_unreadable" };
  }
  const entries = readCentral(buf);
  if (!entries) return { ok: false, reason: "docx_builtin_zip_unsupported" };
  const target = entries.find((e) => e.name === TARGET);
  if (!target) return { ok: false, reason: "docx_builtin_missing_document_xml" };
  const xmlBuf = readEntry(buf, target);
  if (!xmlBuf) return { ok: false, reason: "docx_builtin_zip_unsupported" };
  const text = wordXmlToStructuredText(xmlBuf.toString("utf8"));
  if (!text) return { ok: false, reason: "docx_builtin_empty" };
  return { ok: true, text, tool: "builtin-docx" };
}
