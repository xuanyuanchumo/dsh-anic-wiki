/**
 * 离线知识来源清单与漂移校验（L0，纯 Node 标准库）：
 * 校验 starter 包条目哈希/字节数、sources.json 与 pack.json 一一对应、来源 URL 白名单、
 * 官方版本基线记录与核对时效（maxAgeDays），供 lint-kb 与 CLI 复用。
 * 边界：纯离线；不访问网络；不读写包外文件；非法输入返回结构化错误不抛异常。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DAY_MS = 24 * 60 * 60 * 1000;
const PACK_ID_RE = /^[a-z0-9][a-z0-9._-]{2,60}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseIsoDateUtc(raw) {
  if (typeof raw !== "string" || !DATE_RE.test(raw)) return null;
  const [y, m, d] = raw.split("-").map(Number);
  const ms = Date.UTC(y, m - 1, d);
  const dt = new Date(ms);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return ms;
}

function startOfUtcDay(input) {
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return null;
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

const ENTRY_SEGMENT_RE =
  /^[A-Za-z0-9\u3400-\u4dbf\u4e00-\u9fff][A-Za-z0-9._\-\u3400-\u4dbf\u4e00-\u9fff]{0,80}$/;

function hasControlChar(raw) {
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function safeEntryPath(raw) {
  if (typeof raw !== "string" || raw === "" || raw.length > 160) return null;
  if (raw.includes("\\") || raw.startsWith("/") || hasControlChar(raw)) return null;
  const parts = raw.split("/");
  if (parts.length < 2 || parts.some((p) => p === "" || p === "." || p === "..")) return null;
  if (parts[0] !== "docs" || !raw.endsWith(".md")) return null;
  const stem = parts[parts.length - 1].slice(0, -3);
  if (!stem || !ENTRY_SEGMENT_RE.test(stem)) return null;
  for (let i = 1; i < parts.length - 1; i += 1) {
    if (!ENTRY_SEGMENT_RE.test(parts[i])) return null;
  }
  return raw;
}

function normalizeText(text) {
  return text.replace(/\r\n/g, "\n").replace(/\uFEFF/g, "");
}

function sha256(data) {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function validHttpsUrl(raw) {
  if (typeof raw !== "string") return false;
  try {
    const url = new URL(raw);
    return url.protocol === "https:" && url.hostname.length > 0 && url.hostname !== "localhost";
  } catch {
    return false;
  }
}

/** 校验单个 starter 包目录；返回 { ok, errors, warnings, summary }。 */
export function checkStarterDrift(options = {}) {
  const packDir = options.packDir
    ? path.resolve(options.packDir)
    : path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "packs/starter");
  const nowMs = startOfUtcDay(options.now ?? new Date());
  const errors = [];
  const warnings = [];
  const pushError = (msg) => errors.push(msg);
  if (!packDir || !fs.existsSync(packDir)) {
    pushError(`知识包目录不存在：${String(options.packDir)}`);
    return { ok: false, errors, warnings, summary: null };
  }
  if (nowMs === null) {
    pushError("now 不是合法日期");
    return { ok: false, errors, warnings, summary: null };
  }

  const readJsonFile = (name) => {
    const file = path.join(packDir, name);
    if (!fs.existsSync(file)) {
      pushError(`缺少 ${name}`);
      return null;
    }
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile()) {
      pushError(`${name} 必须是普通文件（拒绝符号链接）`);
      return null;
    }
    try {
      return JSON.parse(normalizeText(fs.readFileSync(file, "utf8")));
    } catch {
      pushError(`${name} 不是合法 JSON`);
      return null;
    }
  };

  const manifest = readJsonFile("pack.json");
  const sourcesDoc = readJsonFile("sources.json");
  if (!manifest || !sourcesDoc) {
    return { ok: false, errors, warnings, summary: null };
  }

  if (manifest.schemaVersion !== 1)
    pushError(`pack.json schemaVersion 非 1：${manifest.schemaVersion}`);
  if (typeof manifest.id !== "string" || !PACK_ID_RE.test(manifest.id)) {
    pushError(`pack.json 非法 id：${String(manifest.id)}`);
  }
  if (typeof manifest.version !== "string" || manifest.version.trim() === "") {
    pushError("pack.json 缺少 version");
  }
  if (sourcesDoc.schemaVersion !== 1) {
    pushError(`sources.json schemaVersion 非 1：${sourcesDoc.schemaVersion}`);
  }
  if (sourcesDoc.packId !== manifest.id) {
    pushError(`sources.json packId(${sourcesDoc.packId}) 与 pack.json id(${manifest.id}) 不一致`);
  }
  if (sourcesDoc.reviewedPackVersion !== manifest.version) {
    pushError(
      `来源清单未随包版本刷新：pack=${manifest.version}，sources.reviewedPackVersion=${sourcesDoc.reviewedPackVersion}`,
    );
  }
  const maxAgeDays =
    Number.isInteger(sourcesDoc.maxAgeDays) && sourcesDoc.maxAgeDays > 0
      ? sourcesDoc.maxAgeDays
      : 180;
  if (maxAgeDays !== sourcesDoc.maxAgeDays) pushError("sources.json maxAgeDays 必须为正整数");
  const reviewedMs = parseIsoDateUtc(sourcesDoc.reviewedAt);
  if (reviewedMs === null) pushError("sources.json reviewedAt 必须为 YYYY-MM-DD");
  else {
    const reviewedAge = Math.floor((nowMs - reviewedMs) / DAY_MS);
    if (reviewedAge < -1)
      pushError(`sources.json reviewedAt 晚于当前日期：${sourcesDoc.reviewedAt}`);
    else if (reviewedAge > maxAgeDays) {
      pushError(
        `来源清单已过期：reviewedAt=${sourcesDoc.reviewedAt}，距今 ${reviewedAge} 天 > ${maxAgeDays} 天`,
      );
    }
  }

  const entries = Array.isArray(manifest.entries) ? manifest.entries : [];
  if (entries.length === 0) pushError("pack.json entries 为空");
  const sources = Array.isArray(sourcesDoc.sources) ? sourcesDoc.sources : [];
  if (sources.length === 0) pushError("sources.json sources 为空");

  const sourceByPath = new Map();
  for (const src of sources) {
    if (!src || typeof src !== "object" || Array.isArray(src)) {
      pushError("sources.json 含非法条目对象");
      continue;
    }
    const relPath = safeEntryPath(src.path);
    if (!relPath) {
      pushError(`sources.json 非法条目路径：${String(src.path)}`);
      continue;
    }
    if (sourceByPath.has(relPath)) pushError(`sources.json 重复条目：${relPath}`);
    sourceByPath.set(relPath, src);
    if (!validHttpsUrl(src.sourceUrl)) {
      pushError(`sources.json ${relPath} 来源 URL 必须为 https 公网地址`);
    }
    if (typeof src.officialVersion !== "string" || src.officialVersion.trim() === "") {
      pushError(`sources.json ${relPath} 缺少 officialVersion 官方版本基线`);
    }
    if (typeof src.publisher !== "string" || src.publisher.trim() === "") {
      pushError(`sources.json ${relPath} 缺少 publisher`);
    }
    const checkedMs = parseIsoDateUtc(src.checkedAt);
    if (checkedMs === null) {
      pushError(`sources.json ${relPath} checkedAt 必须为 YYYY-MM-DD`);
    } else {
      const age = Math.floor((nowMs - checkedMs) / DAY_MS);
      if (age < -1) pushError(`sources.json ${relPath} checkedAt 晚于当前日期`);
      else if (age > maxAgeDays) {
        pushError(
          `来源核对已过期：${relPath} checkedAt=${src.checkedAt}（${age} 天 > ${maxAgeDays} 天）`,
        );
      } else if (age > maxAgeDays - 30) {
        warnings.push(`来源核对临近到期：${relPath} 剩余 ${maxAgeDays - age} 天`);
      }
    }
  }

  const manifestSourceUrls = new Set(Array.isArray(manifest.sources) ? manifest.sources : []);
  const DOC_TYPES = new Set(["skill", "concept", "reference"]);
  const seenPaths = new Set();
  let freshCount = 0;
  let maxAgeSeen = 0;
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      pushError("pack.json 含非法 entry 对象");
      continue;
    }
    const relPath = safeEntryPath(entry.path);
    if (!relPath) {
      pushError(`pack.json 非法条目路径：${String(entry.path)}`);
      continue;
    }
    if (seenPaths.has(relPath)) pushError(`pack.json 重复条目：${relPath}`);
    seenPaths.add(relPath);
    if (entry.docType !== undefined && !DOC_TYPES.has(entry.docType)) {
      pushError(`pack.json 非法知识类型：${relPath} -> ${String(entry.docType)}`);
    }
    const abs = path.resolve(packDir, ...relPath.split("/"));
    if (!abs.startsWith(packDir + path.sep)) {
      pushError(`条目越界：${relPath}`);
      continue;
    }
    if (!fs.existsSync(abs)) {
      pushError(`条目文件缺失：${relPath}`);
      continue;
    }
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink() || !st.isFile()) {
      pushError(`条目不是普通文件：${relPath}`);
      continue;
    }
    const text = normalizeText(fs.readFileSync(abs, "utf8"));
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes !== entry.bytes) {
      pushError(`条目字节数漂移：${relPath}（manifest ${entry.bytes}，实际 ${bytes}）`);
    }
    const digest = sha256(text);
    if (digest !== entry.sha256) {
      pushError(`条目 sha256 漂移：${relPath}（manifest ${entry.sha256}，实际 ${digest}）`);
    }
    if (!manifestSourceUrls.has(entry.sourceUrl)) {
      pushError(`pack.json sources 未登记条目来源：${relPath}`);
    }
    const src = sourceByPath.get(relPath);
    if (!src) {
      pushError(`sources.json 缺少条目来源记录：${relPath}`);
      continue;
    }
    for (const field of ["title", "category", "sourceUrl"]) {
      if (src[field] !== entry[field]) {
        pushError(`来源清单与 pack.json 字段不一致：${relPath}.${field}`);
      }
    }
    if (src.kbId !== undefined && src.kbId !== entry.kbId) {
      pushError(`来源清单与 pack.json 字段不一致：${relPath}.kbId`);
    }
    const capturedMs = parseIsoDateUtc(entry.capturedAt);
    const checkedMs = parseIsoDateUtc(src.checkedAt);
    if (capturedMs === null) pushError(`pack.json ${relPath} capturedAt 必须为 YYYY-MM-DD`);
    if (capturedMs !== null && checkedMs !== null && checkedMs < capturedMs) {
      pushError(`来源核对早于正文捕获：${relPath} checkedAt < capturedAt`);
    }
    if (checkedMs !== null) {
      const age = Math.floor((nowMs - checkedMs) / DAY_MS);
      if (age <= maxAgeDays) freshCount += 1;
      if (age > maxAgeSeen) maxAgeSeen = age;
    }
  }
  for (const relPath of sourceByPath.keys()) {
    if (!seenPaths.has(relPath)) pushError(`sources.json 含 pack.json 未登记的条目：${relPath}`);
  }
  for (const url of manifestSourceUrls) {
    if (!validHttpsUrl(url)) pushError(`pack.json sources 含非法 URL：${String(url)}`);
    const covered = [...sourceByPath.values()].some((s) => s?.sourceUrl === url);
    if (!covered && seenPaths.size > 0) {
      pushError(`pack.json sources 含未被 sources.json 覆盖的 URL：${url}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    summary: {
      packId: manifest.id,
      version: manifest.version,
      entries: entries.length,
      sources: sources.length,
      fresh: freshCount,
      maxAgeDays,
      maxAgeSeenDays: maxAgeSeen,
    },
  };
}

/** CLI 入口：node scripts/check-starter-drift.mjs [--dir packs/starter] [--now YYYY-MM-DD] [--json] */
export function runStarterDriftCli(argv = process.argv.slice(2)) {
  const dirIdx = argv.indexOf("--dir");
  const nowIdx = argv.indexOf("--now");
  const json = argv.includes("--json");
  const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const packDir = path.resolve(defaultRoot, dirIdx >= 0 ? argv[dirIdx + 1] : "packs/starter");
  const now = nowIdx >= 0 ? new Date(`${argv[nowIdx + 1]}T00:00:00Z`) : new Date();
  const result = checkStarterDrift({ packDir, now });
  if (json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    for (const warn of result.warnings) console.warn(`WARN ${warn}`);
    for (const err of result.errors) console.error(`FAIL ${err}`);
    if (result.ok && result.summary) {
      const s = result.summary;
      console.log(
        `starter-drift: ok ${s.packId}@${s.version}（${s.entries} 条目/${s.sources} 来源，时效 ≤${s.maxAgeDays} 天，最旧 ${s.maxAgeSeenDays} 天）`,
      );
    } else {
      console.error("starter-drift: failed");
    }
  }
  return result.ok ? 0 : 1;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) process.exit(runStarterDriftCli());
