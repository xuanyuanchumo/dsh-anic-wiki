/** fixture Vault 结构校验：frontmatter、三节、sources、wikilink、expectedSha256 合法性。 */
import crypto from "node:crypto";
import { exists, fail, finish, frontmatter, ok, read, rel, walk } from "./lib.mjs";
import { checkStarterDrift } from "./check-starter-drift.mjs";
import { checkKnowledgeRepo } from "./check-kb-repo.mjs";

const pages = walk("fixtures/vault/pages", (f) => f.endsWith(".md"));
if (pages.length < 2) fail("fixture vault needs at least 2 pages");
const ids = new Set();
const docs = [];
for (const file of pages) {
  const text = read(rel(file));
  const fm = frontmatter(text);
  const name = rel(file);
  if (!fm) {
    fail(`${name}: missing frontmatter`);
    continue;
  }
  if (!fm.pageId || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(fm.pageId)) fail(`${name}: invalid pageId`);
  ids.add(fm.pageId);
  for (const key of ["title", "type", "tags", "sources", "updated"]) {
    if (!(key in fm)) fail(`${name}: frontmatter missing ${key}`);
  }
  const sources = Array.isArray(fm.sources) ? fm.sources : [];
  if (sources.length === 0) fail(`${name}: sources must be non-empty`);
  for (const source of sources) {
    if (!exists(source)) fail(`${name}: source missing ${source}`);
  }
  const body = text.slice(text.indexOf("\n---\n") + 5);
  if (!["daily", "query"].includes(String(fm.type ?? ""))) {
    const sections = ["## Key Facts", "## Related Pages", "## Related Sources"];
    if (fm.type === "skill") sections.push("## Procedure", "## Verification");
    for (const section of sections) {
      if (!body.split(/\r?\n/).some((line) => line.trim() === section)) {
        fail(`${name}: missing section ${section}`);
      }
    }
  }
  docs.push({ file, name, fm, body });
}
for (const { name, body, fm } of docs) {
  for (const match of body.matchAll(/\[\[([^\]|#]+)(?:[|#][^\]]*)?\]\]/g)) {
    const target = match[1].trim();
    if (!ids.has(target)) fail(`${name}: broken wikilink [[${target}]]`);
  }
  if ("expectedSha256" in fm) {
    const value = String(fm.expectedSha256);
    if (!/^[a-f0-9]{64}$/.test(value)) fail(`${name}: expectedSha256 must be 64 lowercase hex`);
    else {
      const actual = crypto.createHash("sha256").update(body, "utf8").digest("hex");
      if (actual !== value) fail(`${name}: expectedSha256 mismatch`);
    }
  }
  if ("sources" in fm && fm.sources.length === 0) fail(`${name}: sources empty`);
}
const driftNow = process.env.AWIKI_STARTER_NOW || new Date();
const drift = checkStarterDrift({ now: driftNow });
for (const warn of drift.warnings) console.warn(`WARN starter-drift: ${warn}`);
for (const err of drift.errors) fail(`starter-drift: ${err}`);
if (drift.ok && drift.summary) {
  const s = drift.summary;
  ok(
    `starter-drift ${s.packId}@${s.version} (${s.entries} entries, ${s.sources} sources, reviewed ≤${s.maxAgeDays}d)`,
  );
}
// 外部知识仓库（fixtures/anic-wiki-repo 及 --kb-repo 指定目录）协议/快照/页面闭环体检
const kbRepoDir = process.env.AWIKI_KB_REPO || "fixtures/anic-wiki-repo";
const kbRepo = checkKnowledgeRepo(kbRepoDir);
for (const warn of kbRepo.warnings) console.warn(`WARN kb-repo: ${warn}`);
for (const err of kbRepo.errors) fail(`kb-repo: ${err}`);
if (kbRepo.ok) {
  ok(
    `kb-repo ${kbRepo.stats.pages} pages / ${kbRepo.stats.rawPointers} raw / ` +
      `${kbRepo.stats.snapshots} snapshots / ${kbRepo.stats.wikilinks} wikilinks (${kbRepoDir})`,
  );
}
ok(`lint-kb validated ${docs.length} fixture pages, wikilinks and sources`);
finish("lint-kb");
