/**
 * 多知识库存储链路测试：Vault frontmatter 归属、遗留推断/保持、证据索引隔离与 v1→v2 迁移。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { FileGuard } from "../../src/stores/file-guard";
import { VaultFsStore } from "../../src/adapters/vault-fs-store";
import { MemoryWikiStore } from "../../src/adapters/memory-wiki-store";
import { MemoryLexicalIndex } from "../../src/adapters/memory-lexical-index";
import { SqliteFts5Index } from "../../src/adapters/sqlite-fts5-index";
import { sha256Hex } from "../../src/core/hash";
import type { DocumentInput, ProposalRecord } from "../../src/contracts/ports";

const tmpDirs: string[] = [];

async function makeTemp(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-kb-"));
  tmpDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tmpDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

function makeProposal(
  proposalId: string,
  targetPageId: string,
  patch: Partial<ProposalRecord["patch"]> & { type: ProposalRecord["patch"]["type"] },
  baseSha256: string | null = null,
): ProposalRecord {
  const nowIso = "2026-12-20T00:00:00.000Z";
  return {
    proposalId,
    kind: "page",
    targetPageId,
    baseSha256,
    patch: {
      operation: "create",
      title: targetPageId,
      aliases: [],
      tags: [],
      summary: targetPageId,
      body: "## Key Facts\n\n- fact\n\n## Related Pages\n\n## Related Sources\n",
      sources: ["aaaaaaaaaaaaaaaa#0"],
      ...patch,
    },
    sources: ["aaaaaaaaaaaaaaaa#0"],
    summary: targetPageId,
    origin: "compile",
    originRef: `ref-${proposalId}`,
    status: "pending",
    createdAt: nowIso,
    expiresAt: "2026-12-27T00:00:00.000Z",
  };
}

function makeDoc(docId: string, kbId: string | undefined, content: string): DocumentInput {
  return {
    docId,
    sourcePath: `fixtures/${docId}.md`,
    sourceName: `${docId}.md`,
    sha256: sha256Hex(docId),
    byteSize: content.length,
    ...(kbId !== undefined ? { kbId } : {}),
    chunks: [
      {
        ordinal: 0,
        headingPath: "# 标题",
        content,
        contentHash: sha256Hex(content),
        start: 0,
        end: content.length,
      },
    ],
  };
}

describe("vault knowledge-base ownership", () => {
  it("infers legacy kb by page type, writes kb to frontmatter, preserves or moves on update", async () => {
    const vault = await makeTemp();
    const guard = new FileGuard([vault]);
    const store = new VaultFsStore(vault, guard);

    await store.commit(
      makeProposal("p-1", "concept-alpha", { type: "concept", title: "Alpha" }),
      "2026-12-20T00:00:00.000Z",
    );
    await store.commit(
      makeProposal("p-2", "project-beta", { type: "project", title: "Beta" }),
      "2026-12-20T00:01:00.000Z",
    );
    expect((await store.getPage("concept-alpha"))?.kbId).toBe("general");
    expect((await store.getPage("project-beta"))?.kbId).toBe("project");

    await store.commit(
      makeProposal("p-3", "exp-gamma", { type: "concept", title: "Gamma", kbId: "experience" }),
      "2026-12-20T00:02:00.000Z",
    );
    expect((await store.getPage("exp-gamma"))?.kbId).toBe("experience");
    const raw = await fs.readFile(path.join(vault, "concepts", "exp-gamma.md"), "utf8");
    expect(raw).toContain('kb: "experience"');

    await store.commit(
      makeProposal(
        "p-4",
        "exp-gamma",
        {
          operation: "update",
          type: "concept",
          title: "Gamma",
          body: "## Key Facts\n\n- updated\n",
        },
        (await store.getPage("exp-gamma"))!.sha256,
      ),
      "2026-12-20T00:03:00.000Z",
    );
    expect((await store.getPage("exp-gamma"))?.kbId).toBe("experience");

    await store.commit(
      makeProposal(
        "p-5",
        "exp-gamma",
        { operation: "update", type: "concept", title: "Gamma", kbId: "project" },
        (await store.getPage("exp-gamma"))!.sha256,
      ),
      "2026-12-20T00:04:00.000Z",
    );
    expect((await store.getPage("exp-gamma"))?.kbId).toBe("project");

    // 模拟旧版页面（frontmatter 无 kb）：project 页归 project，其余归 general
    const legacyConcept = await fs.readFile(
      path.join(vault, "concepts", "concept-alpha.md"),
      "utf8",
    );
    await fs.writeFile(
      path.join(vault, "concepts", "concept-alpha.md"),
      legacyConcept.replace(/^kb:.*\n/m, ""),
      "utf8",
    );
    expect((await store.getPage("concept-alpha"))?.kbId).toBe("general");
    const legacyProject = await fs.readFile(
      path.join(vault, "projects", "project-beta.md"),
      "utf8",
    );
    await fs.writeFile(
      path.join(vault, "projects", "project-beta.md"),
      legacyProject.replace(/^kb:.*\n/m, ""),
      "utf8",
    );
    expect((await store.getPage("project-beta"))?.kbId).toBe("project");
  });

  it("memory wiki store keeps the same kb semantics", async () => {
    const store = new MemoryWikiStore();
    await store.commit(
      makeProposal("p-m1", "daily-2026-12-20", { type: "daily" }),
      "2026-12-20T00:00:00.000Z",
    );
    expect((await store.getPage("daily-2026-12-20"))?.kbId).toBe("general");
    await store.commit(
      makeProposal("p-m2", "exp-page", { type: "concept", kbId: "experience" }),
      "2026-12-20T00:01:00.000Z",
    );
    expect((await store.getPage("exp-page"))?.kbId).toBe("experience");
    const current = (await store.getPage("exp-page"))!;
    await store.commit(
      makeProposal("p-m3", "exp-page", { operation: "update", type: "concept" }, current.sha256),
      "2026-12-20T00:02:00.000Z",
    );
    expect((await store.getPage("exp-page"))?.kbId).toBe("experience");
  });
});

describe("evidence index knowledge-base partition", () => {
  it("memory and sqlite indexes filter hits by kbIds and update index hash when kb changes", async () => {
    const memory = new MemoryLexicalIndex();
    await memory.open();
    const sqliteDir = await makeTemp();
    const sqlite = new SqliteFts5Index(path.join(sqliteDir, "kb.sqlite"));
    await sqlite.open();
    try {
      for (const index of [memory, sqlite] as const) {
        await index.replaceDocument(
          makeDoc("doc-general", undefined, "知识库通用条目"),
          "2026-12-20T00:00:00.000Z",
        );
        await index.replaceDocument(
          makeDoc("doc-exp", "experience", "知识库经验条目"),
          "2026-12-20T00:00:00.000Z",
        );
        await index.replaceDocument(
          makeDoc("doc-proj", "project", "知识库项目条目"),
          "2026-12-20T00:00:00.000Z",
        );
        const all = await index.search({ query: "知识库", topK: 10 });
        expect(all.map((h) => h.docId).sort()).toEqual(["doc-exp", "doc-general", "doc-proj"]);
        const onlyExp = await index.search({ query: "知识库", topK: 10, kbIds: ["experience"] });
        expect(onlyExp.map((h) => h.docId)).toEqual(["doc-exp"]);
        const none = await index.search({ query: "知识库", topK: 10, kbIds: [] });
        expect(none).toEqual([]);
        expect((await index.listDocuments()).find((d) => d.docId === "doc-general")?.kbId).toBe(
          "general",
        );

        const before = await index.indexHash();
        await index.replaceDocument(
          makeDoc("doc-general", "experience", "知识库通用条目"),
          "2026-12-20T00:01:00.000Z",
        );
        expect(await index.indexHash()).not.toBe(before);
        const moved = await index.search({ query: "知识库", topK: 10, kbIds: ["experience"] });
        expect(moved.map((h) => h.docId).sort()).toEqual(["doc-exp", "doc-general"]);
      }
    } finally {
      memory.close();
      sqlite.close();
    }
  });

  it("sqlite open migrates legacy documents table missing kb_id idempotently", async () => {
    const dir = await makeTemp();
    const file = path.join(dir, "legacy.sqlite");
    const { DatabaseSync } = await import("node:sqlite");
    const legacy = new DatabaseSync(file);
    legacy.exec(`
      CREATE TABLE documents (
        doc_id TEXT PRIMARY KEY,
        source_name TEXT NOT NULL,
        source_path TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        chunk_count INTEGER NOT NULL,
        imported_at TEXT NOT NULL
      );
      CREATE TABLE chunks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_id TEXT NOT NULL,
        ordinal INTEGER NOT NULL,
        heading_path TEXT NOT NULL,
        content TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        start_offset INTEGER NOT NULL,
        end_offset INTEGER NOT NULL,
        UNIQUE(doc_id, ordinal)
      );
      INSERT INTO documents VALUES ('legacy00000001','old.md','fixtures/old.md','${sha256Hex("old")}',10,1,'2026-12-19T00:00:00.000Z');
      INSERT INTO chunks(doc_id,ordinal,heading_path,content,content_hash,start_offset,end_offset)
        VALUES ('legacy00000001',0,'# 锁','锁 记录','${sha256Hex("锁 记录")}',0,4);
    `);
    legacy.close();

    const sqlite = new SqliteFts5Index(file);
    await sqlite.open();
    const doc = await sqlite.getDocument("legacy00000001");
    expect(doc?.kbId).toBe("general");
    const hits = await sqlite.search({ query: "锁", topK: 5, kbIds: ["general"] });
    expect(hits.map((h) => h.docId)).toEqual(["legacy00000001"]);
    sqlite.close();

    // 二次打开幂等
    const again = new SqliteFts5Index(file);
    await again.open();
    expect((await again.getDocument("legacy00000001"))?.kbId).toBe("general");
    again.close();
    const raw = new DatabaseSync(file);
    const version = raw.prepare("PRAGMA user_version").get() as { user_version?: number };
    raw.close();
    expect(version.user_version).toBe(2);
  });
});
