/**
 * 外部 anic-wiki 知识仓库校验：协议清单、证据快照哈希、Vault 页面结构与 wikilink 闭环。
 * 用途：在把知识仓库推送为远程私有远端、或把它挂到 `storage.mode=git` 之前做一次离线体检，
 * 避免「页面已写但快照缺失 / sources 指针指向不存在的 docId / wikilink 悬空」这类只在
 * 运行时才暴露的问题。
 * 边界：只读校验，不写仓库、不联网、不校验远端可见性（公开远端阻断由插件运行期负责）。
 * 失败模式：任一不变量不成立即 FAIL 并列出具体文件；目录不存在直接失败。
 * 质量属性：FR-42/FR-43、MNT-03、REL-04。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_KIND = "anic-wiki-knowledge";
const PAGE_ID_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DOC_ID_RE = /^[a-f0-9]{16}$/;

export function parseFrontmatter(text) {
  if (!text.startsWith("---\n")) return null;
  const end = text.indexOf("\n---\n", 4);
  if (end < 0) return null;
  const data = {};
  let key = "";
  for (const line of text.slice(4, end).split("\n")) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && key) {
      if (!Array.isArray(data[key])) data[key] = [];
      data[key].push(item[1].trim());
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    key = kv[1];
    const value = kv[2].trim();
    if (value === "") data[key] = [];
    else if (value.startsWith("[") && value.endsWith("]")) {
      data[key] = value
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else data[key] = value.replace(/^["']|["']$/g, "");
  }
  return { data, body: text.slice(end + 5) };
}

function listFiles(dir, ext) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.name.endsWith(ext)) out.push(full);
    }
  };
  walk(dir);
  return out.sort((a, b) => a.localeCompare(b));
}

const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const relPosix = (root, p) => path.relative(root, p).replaceAll("\\", "/");

/**
 * 校验知识仓库；返回 `{ok, errors, warnings, stats}`，不抛异常。
 * @param {string} repoDir 知识仓库根目录（含 `anic-wiki-repo.json`）
 */
export function checkKnowledgeRepo(repoDir) {
  const root = path.resolve(repoDir);
  const errors = [];
  const warnings = [];
  const stats = { pages: 0, snapshots: 0, rawPointers: 0, wikilinks: 0 };

  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    return { ok: false, errors: [`repo dir not found: ${root}`], warnings, stats };
  }

  // 1) 协议清单
  const manifestPath = path.join(root, "anic-wiki-repo.json");
  if (!fs.existsSync(manifestPath)) {
    errors.push("missing anic-wiki-repo.json");
  } else {
    let manifest;
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    } catch (err) {
      errors.push(`anic-wiki-repo.json parse error: ${String(err)}`);
    }
    if (manifest) {
      if (manifest.repoKind !== DEFAULT_KIND) {
        errors.push(`repoKind must be ${DEFAULT_KIND}, got ${String(manifest.repoKind)}`);
      }
      if (!Number.isInteger(manifest.schemaVersion) || manifest.schemaVersion < 1) {
        errors.push("schemaVersion must be a positive integer");
      }
      if (!["portable", "pages_only"].includes(manifest.snapshotPolicy)) {
        errors.push(
          `snapshotPolicy must be portable|pages_only, got ${String(manifest.snapshotPolicy)}`,
        );
      }
    }
  }

  // 2) 原始指针 + 快照哈希闭环
  const rawFiles = listFiles(path.join(root, "raw"), ".json");
  const knownDocIds = new Set();
  for (const file of rawFiles) {
    stats.rawPointers += 1;
    const name = path.basename(file, ".json");
    let pointer;
    try {
      pointer = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      errors.push(`${relPosix(root, file)}: parse error ${String(err)}`);
      continue;
    }
    if (!DOC_ID_RE.test(name))
      errors.push(`${relPosix(root, file)}: docId filename must be 16 hex`);
    if (pointer.docId !== name) {
      errors.push(`${relPosix(root, file)}: docId ${String(pointer.docId)} != filename ${name}`);
    }
    knownDocIds.add(name);
    const snap = pointer.snapshot;
    if (!snap || typeof snap.path !== "string") {
      // pages_only 策略允许没有快照；其余情况视为缺口
      warnings.push(`${relPosix(root, file)}: no snapshot (ok only for pages_only policy)`);
      continue;
    }
    const snapAbs = path.join(root, snap.path);
    if (!fs.existsSync(snapAbs)) {
      errors.push(`${relPosix(root, file)}: snapshot missing ${snap.path}`);
      continue;
    }
    stats.snapshots += 1;
    const buf = fs.readFileSync(snapAbs);
    const actual = sha256(buf);
    if (actual !== snap.sha256) {
      errors.push(`${relPosix(root, file)}: snapshot sha256 mismatch (file=${actual})`);
    }
    if (Number.isInteger(snap.bytes) && buf.length !== snap.bytes) {
      errors.push(`${relPosix(root, file)}: snapshot bytes mismatch (file=${buf.length})`);
    }
  }

  // 3) 快照目录中不应出现无 raw 指针的孤儿文件
  for (const file of listFiles(path.join(root, "sources"), ".md")) {
    const docId = path.basename(file, ".md");
    if (!knownDocIds.has(docId)) {
      warnings.push(`${relPosix(root, file)}: orphan snapshot without raw pointer`);
    }
  }

  // 4) Vault 页面结构与 wikilink 闭环
  const vaultDir = path.join(root, "vault");
  const pageFiles = listFiles(vaultDir, ".md");
  const pageIds = new Set();
  const parsed = [];
  for (const file of pageFiles) {
    const text = fs.readFileSync(file, "utf8");
    const fm = parseFrontmatter(text);
    const name = relPosix(root, file);
    if (!fm) {
      errors.push(`${name}: missing frontmatter`);
      continue;
    }
    const { data, body } = fm;
    const filePageId = path.basename(file, ".md");
    if (!data.pageId) errors.push(`${name}: frontmatter missing pageId`);
    else if (!PAGE_ID_RE.test(data.pageId)) errors.push(`${name}: invalid pageId ${data.pageId}`);
    else if (data.pageId !== filePageId) {
      errors.push(`${name}: pageId ${data.pageId} != filename ${filePageId}`);
    }
    for (const key of ["title", "type", "tags", "sources", "updated"]) {
      if (!(key in data)) errors.push(`${name}: frontmatter missing ${key}`);
    }
    if (data.pageId) {
      if (pageIds.has(data.pageId)) errors.push(`${name}: duplicate pageId ${data.pageId}`);
      pageIds.add(data.pageId);
    }
    const sources = Array.isArray(data.sources) ? data.sources : [];
    if (sources.length === 0) errors.push(`${name}: sources must be non-empty`);
    for (const source of sources) {
      if (!fs.existsSync(path.join(root, source))) {
        errors.push(`${name}: source missing ${source}`);
      }
    }
    // 必需章节（daily/query 页豁免；skill 页另需 Procedure/Verification，与插件 knowledge-standard 一致）
    if (!["daily", "query"].includes(String(data.type ?? ""))) {
      const sections = ["## Key Facts", "## Related Pages", "## Related Sources"];
      if (data.type === "skill") sections.push("## Procedure", "## Verification");
      for (const section of sections) {
        if (!body.split(/\r?\n/).some((line) => line.trim() === section)) {
          errors.push(`${name}: missing section ${section}`);
        }
      }
    }
    parsed.push({ name, body });
  }
  stats.pages = pageFiles.length;

  for (const { name, body } of parsed) {
    for (const m of body.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)) {
      stats.wikilinks += 1;
      const target = m[1].trim();
      if (!pageIds.has(target)) errors.push(`${name}: broken wikilink [[${target}]]`);
    }
  }

  // 5) 派生层不得入库
  for (const forbidden of ["derived", "evidence", "observability", "queue"]) {
    if (fs.existsSync(path.join(root, forbidden))) {
      errors.push(`${forbidden}/ must not be committed to the knowledge repo`);
    }
  }

  return { ok: errors.length === 0, errors, warnings, stats };
}

export function runKnowledgeRepoCli(argv = process.argv.slice(2)) {
  const dirIdx = argv.indexOf("--dir");
  const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const target =
    dirIdx >= 0
      ? path.resolve(argv[dirIdx + 1])
      : path.resolve(defaultRoot, "fixtures/anic-wiki-repo");
  const json = argv.includes("--json");
  const result = checkKnowledgeRepo(target);
  if (json) {
    console.log(JSON.stringify({ dir: target, ...result }, null, 2));
  } else {
    for (const e of result.errors) console.error(`FAIL ${e}`);
    for (const w of result.warnings) console.warn(`WARN ${w}`);
    console.log(
      `checked ${result.stats.pages} pages, ${result.stats.rawPointers} raw pointers, ` +
        `${result.stats.snapshots} snapshots, ${result.stats.wikilinks} wikilinks`,
    );
    console.log(result.ok ? "check-kb-repo: passed" : "check-kb-repo: failed");
  }
  return result.ok;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain && !runKnowledgeRepoCli()) process.exitCode = 1;
