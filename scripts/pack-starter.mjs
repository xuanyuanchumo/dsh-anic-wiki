/**
 * starter 知识包确定性 tar.gz 打包与校验：校验 pack.json 哈希/字节数后生成可分发资产。
 * 用法：node scripts/pack-starter.mjs [--check] [--out <文件>] [--dir packs/starter]
 * 边界：仅打包 pack.json 与 manifest 登记条目；不跟随符号链接；不打包仓库其他文件。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { root } from "./lib.mjs";

const args = process.argv.slice(2);
const checkOnly = args.includes("--check");
const dirArg = args.indexOf("--dir");
const outArg = args.indexOf("--out");
const packDir = path.resolve(root, dirArg >= 0 ? args[dirArg + 1] : "packs/starter");

function fail(message) {
  console.error(`pack-starter: ${message}`);
  process.exit(1);
}

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function normalizeText(text) {
  return text.replace(/\r\n/g, "\n").replace(/\uFEFF/g, "");
}

function hasControlChar(raw) {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function safeRel(raw) {
  if (
    typeof raw !== "string" ||
    raw === "" ||
    raw.length > 160 ||
    raw.startsWith("/") ||
    raw.includes("\\")
  ) {
    fail(`非法条目路径：${String(raw)}`);
  }
  if (hasControlChar(raw)) fail(`条目路径含控制字符：${JSON.stringify(raw)}`);
  const parts = raw.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    fail(`条目路径包含穿越片段：${raw}`);
  }
  const seg =
    /^[A-Za-z0-9\u3400-\u4dbf\u4e00-\u9fff][A-Za-z0-9._\-\u3400-\u4dbf\u4e00-\u9fff]{0,80}$/;
  if (parts[0] !== "docs" || !raw.endsWith(".md")) fail(`条目必须是 docs/*.md：${raw}`);
  const stem = parts[parts.length - 1].slice(0, -3);
  if (!stem || !seg.test(stem)) fail(`非法条目文件名：${raw}`);
  for (let i = 1; i < parts.length - 1; i += 1) {
    if (!seg.test(parts[i])) fail(`非法条目目录名：${raw}`);
  }
  return parts.join("/");
}

const manifestPath = path.join(packDir, "pack.json");
const lst = fs.lstatSync(manifestPath);
if (lst.isSymbolicLink() || !lst.isFile()) fail("pack.json 必须是普通文件");
const manifestRaw = fs.readFileSync(manifestPath, "utf8");
let manifest;
try {
  manifest = JSON.parse(manifestRaw);
} catch {
  fail("pack.json 不是合法 JSON");
}
if (manifest.schemaVersion !== 1) fail(`不支持的 pack schemaVersion：${manifest.schemaVersion}`);
if (typeof manifest.id !== "string" || !/^[a-z0-9][a-z0-9._-]{2,60}$/.test(manifest.id)) {
  fail(`非法知识包 ID：${String(manifest.id)}`);
}
if (typeof manifest.version !== "string" || manifest.version.trim() === "") {
  fail("缺少知识包 version");
}
if (!Array.isArray(manifest.entries) || manifest.entries.length === 0) {
  fail("manifest 缺少 entries");
}
if (manifest.entries.length > 64) fail("manifest 条目超过 64 个上限");

const entries = new Map();
const DOC_TYPES = new Set(["skill", "concept", "reference"]);
entries.set("pack.json", Buffer.from(normalizeText(manifestRaw), "utf8"));
const seen = new Set();
for (const entry of manifest.entries) {
  const rel = safeRel(entry?.path);
  if (entry?.docType !== undefined && !DOC_TYPES.has(entry.docType)) {
    fail(`非法知识类型：${rel} -> ${String(entry.docType)}`);
  }
  if (!rel.startsWith("docs/") || !rel.endsWith(".md")) fail(`条目必须是 docs/*.md：${rel}`);
  if (seen.has(rel)) fail(`重复条目：${rel}`);
  seen.add(rel);
  const abs = path.resolve(packDir, ...rel.split("/"));
  if (!abs.startsWith(packDir + path.sep)) fail(`条目越界：${rel}`);
  const st = fs.lstatSync(abs);
  if (st.isSymbolicLink() || !st.isFile()) fail(`条目不是普通文件：${rel}`);
  const text = normalizeText(fs.readFileSync(abs, "utf8"));
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes !== entry.bytes)
    fail(`条目字节数不匹配：${rel}（manifest ${entry.bytes}，实际 ${bytes}）`);
  if (sha256(text) !== entry.sha256) fail(`条目 sha256 不匹配：${rel}`);
  entries.set(rel, Buffer.from(text, "utf8"));
}

function writeOctal(buf, offset, len, value) {
  const octal = Math.max(0, Math.floor(value)).toString(8);
  if (octal.length > len - 1) fail("tar 字段溢出");
  buf.write(`${octal.padStart(len - 1, "0")}\0`, offset, len, "ascii");
}

function header(rel, size) {
  const buf = Buffer.alloc(512, 0);
  let name = rel;
  let prefix = "";
  // USTAR name/prefix 上限按 UTF-8 字节计，中文文件名不能按 JS 字符数判断。
  if (Buffer.byteLength(name, "utf8") > 100) {
    const cut = name.lastIndexOf("/");
    if (cut <= 0) fail(`条目路径过长（USTAR name 超过 100 字节）：${rel}`);
    prefix = name.slice(0, cut);
    name = name.slice(cut + 1);
    if (Buffer.byteLength(prefix, "utf8") > 155 || Buffer.byteLength(name, "utf8") > 100) {
      fail(`条目路径过长：${rel}`);
    }
  }
  buf.write(name, 0, 100, "utf8");
  writeOctal(buf, 100, 8, 0o644);
  writeOctal(buf, 108, 8, 0);
  writeOctal(buf, 116, 8, 0);
  writeOctal(buf, 124, 12, size);
  writeOctal(buf, 136, 12, 0);
  buf.fill(0x20, 148, 156);
  buf[156] = 0x30;
  buf.write("ustar", 257, 6, "ascii");
  buf.write("00", 263, 2, "ascii");
  buf.write(prefix, 345, 155, "utf8");
  let sum = 0;
  for (const byte of buf) sum += byte;
  buf.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return buf;
}

function buildTarGz() {
  const parts = [];
  // 码点序比较保证跨 locale 确定性（localeCompare 会受运行环境语言排序影响）。
  for (const rel of [...entries.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    const data = entries.get(rel);
    parts.push(header(rel, data.byteLength));
    parts.push(data);
    const pad = (512 - (data.byteLength % 512)) % 512;
    if (pad > 0) parts.push(Buffer.alloc(pad, 0));
  }
  parts.push(Buffer.alloc(1024, 0));
  return zlib.gzipSync(Buffer.concat(parts), { level: 9 });
}

const archive = buildTarGz();
const archiveSha = sha256(archive);
const outFile = path.resolve(
  root,
  outArg >= 0
    ? args[outArg + 1]
    : `build/packs/dsh-anic-wiki.${manifest.id.split(".").pop()}-${manifest.version}.tar.gz`,
);

if (checkOnly) {
  const again = buildTarGz();
  if (sha256(again) !== archiveSha) fail("确定性打包校验失败：两次输出哈希不一致");
  console.log(
    `pack-starter: ok ${manifest.id}@${manifest.version} (${manifest.entries.length} entries, ${archive.byteLength} bytes, sha256 ${archiveSha})`,
  );
  process.exit(0);
}

fs.mkdirSync(path.dirname(outFile), { recursive: true });
fs.writeFileSync(outFile, archive);
console.log(
  `pack-starter: ${path.relative(root, outFile)} (${archive.byteLength} bytes, sha256 ${archiveSha})`,
);
