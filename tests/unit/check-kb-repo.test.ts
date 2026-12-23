/**
 * 外部知识仓库校验器单测（FR-42/FR-43）：协议清单、快照哈希闭环、页面结构与 wikilink、
 * 派生层不入库。全部使用临时目录构造夹具，不触碰真实仓库。
 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { checkKnowledgeRepo, parseFrontmatter } from "../../scripts/check-kb-repo.mjs";

const dirs: string[] = [];

async function makeRepo() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "awiki-repo-"));
  dirs.push(dir);
  await fs.mkdir(path.join(dir, "raw"), { recursive: true });
  await fs.mkdir(path.join(dir, "sources"), { recursive: true });
  await fs.mkdir(path.join(dir, "vault", "concepts"), { recursive: true });
  await fs.writeFile(
    path.join(dir, "anic-wiki-repo.json"),
    JSON.stringify({
      createdBy: "dsh-anic-wiki@0.11.0",
      repoKind: "anic-wiki-knowledge",
      schemaVersion: 1,
      snapshotPolicy: "portable",
    }),
  );
  return dir;
}

async function addSnapshot(dir: string, docId: string, text: string) {
  const rel = `sources/${docId}.md`;
  const buf = Buffer.from(text, "utf8");
  const sha = crypto.createHash("sha256").update(buf).digest("hex");
  await fs.writeFile(path.join(dir, rel), buf);
  await fs.writeFile(
    path.join(dir, `raw/${docId}.json`),
    JSON.stringify({
      docId,
      chunks: 1,
      sha256: sha,
      snapshot: { path: rel, sha256: sha, bytes: buf.length },
      sourceName: `${docId}.md`,
      sourceType: "file",
    }),
  );
  return rel;
}

async function addPage(dir: string, pageId: string, sourceRel: string, extra = "") {
  const body = [
    "---",
    `pageId: ${pageId}`,
    `title: 测试页面 ${pageId}`,
    "type: concept",
    "tags:",
    "  - test",
    "sources:",
    `  - ${sourceRel}`,
    "updated: 2026-12-23",
    "---",
    "",
    `# 测试页面 ${pageId}`,
    "",
    "## Key Facts",
    "",
    "- 一条事实",
    extra,
    "## Related Pages",
    "",
    extra.includes("[[") ? "" : "- 无",
    "## Related Sources",
    "",
    `- ${sourceRel}`,
    "",
  ].join("\n");
  await fs.writeFile(path.join(dir, "vault", "concepts", `${pageId}.md`), body);
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })));
});

describe("checkKnowledgeRepo", () => {
  it("accepts a well-formed repo with closed snapshot and wikilink loops", async () => {
    const dir = await makeRepo();
    const rel = await addSnapshot(dir, "aaaaaaaaaaaaaaaa", "# 源文档\n\n- 事实\n");
    await addPage(dir, "page-a", rel, "- 参见 [[page-b]]\n");
    await addPage(dir, "page-b", rel);

    const res = checkKnowledgeRepo(dir);
    expect(res.errors).toEqual([]);
    expect(res.ok).toBe(true);
    expect(res.stats.pages).toBe(2);
    expect(res.stats.rawPointers).toBe(1);
    expect(res.stats.snapshots).toBe(1);
  });

  it("rejects a snapshot whose bytes no longer match the recorded hash", async () => {
    const dir = await makeRepo();
    const rel = await addSnapshot(dir, "bbbbbbbbbbbbbbbb", "# 原始内容\n");
    await addPage(dir, "page-a", rel);
    await fs.writeFile(path.join(dir, rel), "# 被篡改的内容\n");

    const res = checkKnowledgeRepo(dir);
    expect(res.ok).toBe(false);
    expect(res.errors.join("\n")).toMatch(/snapshot sha256 mismatch/);
  });

  it("rejects broken wikilinks, pageId/filename drift and missing sections", async () => {
    const dir = await makeRepo();
    const rel = await addSnapshot(dir, "cccccccccccccccc", "# 源\n");
    await addPage(dir, "page-a", rel, "- 参见 [[page-missing]]\n");

    // pageId 与文件名不一致 + 缺必需章节
    await fs.writeFile(
      path.join(dir, "vault/concepts/page-b.md"),
      [
        "---",
        "pageId: other-id",
        "title: 错位",
        "type: concept",
        "tags:",
        "  - t",
        "sources:",
        `  - ${rel}`,
        "updated: 2026-12-23",
        "---",
        "",
        "# 错位",
        "",
      ].join("\n"),
    );

    const res = checkKnowledgeRepo(dir);
    const joined = res.errors.join("\n");
    expect(res.ok).toBe(false);
    expect(joined).toMatch(/broken wikilink \[\[page-missing\]\]/);
    expect(joined).toMatch(/pageId other-id != filename page-b/);
    expect(joined).toMatch(/missing section ## Key Facts/);
  });

  it("rejects committed derived layers and bad protocol manifests", async () => {
    const dir = await makeRepo();
    const rel = await addSnapshot(dir, "dddddddddddddddd", "# 源\n");
    await addPage(dir, "page-a", rel);
    await fs.mkdir(path.join(dir, "derived"));
    await fs.writeFile(
      path.join(dir, "anic-wiki-repo.json"),
      JSON.stringify({ repoKind: "wrong", schemaVersion: 0, snapshotPolicy: "nope" }),
    );

    const res = checkKnowledgeRepo(dir);
    const joined = res.errors.join("\n");
    expect(res.ok).toBe(false);
    expect(joined).toMatch(/repoKind must be/);
    expect(joined).toMatch(/schemaVersion must be a positive integer/);
    expect(joined).toMatch(/derived\/ must not be committed/);
  });

  it("fails clearly when the directory does not exist", () => {
    const res = checkKnowledgeRepo(path.join(os.tmpdir(), "awiki-repo-does-not-exist-xyz"));
    expect(res.ok).toBe(false);
    expect(res.errors[0]).toMatch(/repo dir not found/);
  });
});

describe("parseFrontmatter", () => {
  it("parses list and scalar fields and keeps the body", () => {
    const fm = parseFrontmatter("---\npageId: a\ntags:\n  - x\n  - y\n---\nbody text\n");
    expect(fm?.data.pageId).toBe("a");
    expect(fm?.data.tags).toEqual(["x", "y"]);
    expect(fm?.body).toBe("body text\n");
  });

  it("returns null when there is no frontmatter block", () => {
    expect(parseFrontmatter("# no frontmatter\n")).toBeNull();
  });
});
