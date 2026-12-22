/**
 * v0.2.6 边界与一致性加固单测：ISO 日期校验、显式上下文覆盖、SemVer caret/通配符、
 * NFKC 主题归一、跨后端 indexHash、renderPageMarkdown contentHash、空词项向量门控与二进制导入拒绝。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  inferQueryContext,
  normalizeIsoTimestamp,
  versionMatchesRange,
} from "../../src/shared/applicability";
import { isValidVersionRange } from "../../src/shared/applicability-range";
import { normalizeTopicLabel } from "../../src/engines/health";
import { renderPageMarkdown } from "../../src/engines/compiler-validation";
import { parseFrontmatter } from "../../src/core/frontmatter";
import { sha256Hex } from "../../src/core/hash";
import { splitDocument } from "../../src/core/chunk";
import { SqliteFts5Index } from "../../src/adapters/sqlite-fts5-index";
import { MemoryLexicalIndex } from "../../src/adapters/memory-lexical-index";
import { searchEvidenceHybrid } from "../../src/engines/evidence-search";
import { normalizeConfig } from "../../src/config";
import { ImportService } from "../../src/engines/import-service";
import { FileGuard } from "../../src/stores/file-guard";
import type { DocumentInput, LexicalIndex } from "../../src/contracts/ports";

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-h26-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
});

const sampleDoc = (sourceMeta: NonNullable<DocumentInput["sourceMeta"]>): DocumentInput => ({
  docId: "0123456789abcdef",
  sourcePath: "https://example.com/a",
  sourceName: "示例网页",
  sha256: "a".repeat(64),
  byteSize: 42,
  chunks: splitDocument("# 标题\n\n示例正文内容用于计算内容哈希。", {}),
  kbId: "general",
  sourceType: "web",
  sourceMeta,
});

describe("applicability hardening", () => {
  it("rejects calendar overflow and interprets timezone-less timestamps as UTC", () => {
    expect(normalizeIsoTimestamp("2026-02-30")).toBeUndefined();
    expect(normalizeIsoTimestamp("2026-04-31")).toBeUndefined();
    expect(normalizeIsoTimestamp("2026-13-01")).toBeUndefined();
    expect(normalizeIsoTimestamp("2026-01-01T25:00")).toBeUndefined();
    expect(normalizeIsoTimestamp("2026-01-01T10:60")).toBeUndefined();
    expect(normalizeIsoTimestamp("2026-01-01T10:00+24:00")).toBeUndefined();
    expect(normalizeIsoTimestamp("2024-02-29")).toBe("2024-02-29T00:00:00.000Z");
    expect(normalizeIsoTimestamp("2025-02-29")).toBeUndefined();
    expect(normalizeIsoTimestamp("2026-01-01 10:00")).toBe("2026-01-01T10:00:00.000Z");
    expect(normalizeIsoTimestamp("2026-01-01T10:00:00.5")).toBe("2026-01-01T10:00:00.500Z");
    expect(normalizeIsoTimestamp("2026-01-01T10:00:00+0800")).toBe("2026-01-01T02:00:00.000Z");
    expect(normalizeIsoTimestamp("2026-01-01T10:00:00-05:30")).toBe("2026-01-01T15:30:00.000Z");
  });

  it("drops inferred version when explicit language overrides a different inferred language", () => {
    expect(inferQueryContext("Node 20 构建失败", { language: "java" })).toEqual({
      language: "java",
    });
    expect(inferQueryContext("Node 20 构建失败", { language: "java", version: "21" })).toEqual({
      language: "java",
      version: "21",
    });
    expect(inferQueryContext("Node 20 构建失败", { language: "node" })).toEqual({
      language: "node",
      version: "20",
    });
  });

  it("aligns caret partial ranges with SemVer and rejects non-trailing wildcards", () => {
    expect(versionMatchesRange("0.9.0", "^0")).toBe(true);
    expect(versionMatchesRange("1.0.0", "^0")).toBe(false);
    expect(versionMatchesRange("0.0.9", "^0.0")).toBe(true);
    expect(versionMatchesRange("0.1.0", "^0.0")).toBe(false);
    expect(versionMatchesRange("0.0.3", "^0.0.3")).toBe(true);
    expect(versionMatchesRange("0.0.4", "^0.0.3")).toBe(false);
    expect(isValidVersionRange("1.x.3")).toBe(false);
    expect(isValidVersionRange("1.x.x")).toBe(true);
    expect(versionMatchesRange("1.2.3", "1.x.x")).toBe(true);
  });

  it("normalizes full-width topic labels via NFKC", () => {
    expect(normalizeTopicLabel(" ＡＢＣ－１２３　测试 ")).toBe("abc 123 测试");
  });
});

describe("storage and render consistency", () => {
  it("matches SQLite and memory indexHash for identical documents and legacy source_meta key order", async () => {
    const dir = await tempDir();
    const sqlite = new SqliteFts5Index(path.join(dir, "kb.sqlite"));
    const memory = new MemoryLexicalIndex();
    await sqlite.open();
    await memory.open();
    try {
      const doc = sampleDoc({ pageTitle: "标题", sourceUrl: "https://example.com/a" });
      await sqlite.replaceDocument(doc, "2026-12-20T00:00:00.000Z");
      await memory.replaceDocument(doc, "2026-12-20T00:00:00.000Z");
      expect(await sqlite.indexHash()).toBe(await memory.indexHash());
      const mod = (await import("node:sqlite")) as unknown as {
        DatabaseSync: new (location: string) => {
          prepare(sql: string): { run(...args: unknown[]): unknown };
          close(): void;
        };
      };
      const raw = new mod.DatabaseSync(path.join(dir, "kb.sqlite"));
      raw
        .prepare("UPDATE documents SET source_meta = ? WHERE doc_id = ?")
        .run('{"sourceUrl":"https://example.com/a","pageTitle":"标题"}', doc.docId);
      raw.close();
      expect(await sqlite.indexHash()).toBe(await memory.indexHash());
    } finally {
      sqlite.close();
      memory.close();
    }
  });

  it("computes renderPageMarkdown contentHash over the normalized on-disk body", () => {
    const md = renderPageMarkdown(
      {
        pageId: "p-render",
        title: "渲染一致性",
        type: "concept",
        aliases: [],
        tags: [],
        summary: "测试",
        body: "\n\n## Key Facts\n\n前导空行应被归一化。\n",
        sources: ["session:0123456789abcdef"],
        kbId: "experience",
      },
      "2026-12-20T00:00:00.000Z",
    );
    const parsed = parseFrontmatter(md);
    expect(parsed.body.startsWith("## Key Facts")).toBe(true);
    expect(parsed.data.contentHash).toBe(sha256Hex(parsed.body));
  });
});

describe("search and import hardening", () => {
  it("does not call vector lane when query has zero lexical terms", async () => {
    let vectorCalls = 0;
    let searchCalls = 0;
    const fakeIndex = {
      search: async () => {
        searchCalls += 1;
        return [];
      },
      getDocument: async () => undefined,
      getChunk: async () => undefined,
    } as unknown as LexicalIndex;
    const cfg = normalizeConfig({ evidence: { vector: { enabled: true } } }).cfg;
    const result = await searchEvidenceHybrid(
      {
        index: fakeIndex,
        vectorLane: {
          kind: "embedding",
          search: async () => {
            vectorCalls += 1;
            return [{ docId: "0123456789abcdef", chunkId: 0, score: 1 }];
          },
        },
        config: cfg,
      },
      "???",
      { mode: "hybrid" },
    );
    expect(searchCalls).toBe(0);
    expect(vectorCalls).toBe(0);
    expect(result.dto.items).toEqual([]);
  });

  it("rejects binary files with NUL bytes instead of importing garbage text", async () => {
    const dir = await tempDir();
    const bin = path.join(dir, "image.png");
    await fs.writeFile(bin, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02, 0x03]));
    const index = new MemoryLexicalIndex();
    await index.open();
    const svc = new ImportService({
      index,
      guard: new FileGuard([dir]),
      config: normalizeConfig({}).cfg,
      now: () => new Date("2026-12-20T00:00:00.000Z"),
    });
    await expect(svc.importDocument({ path: bin })).rejects.toMatchObject({
      code: "AW_IMPORT_UNSUPPORTED",
    });
    expect(await index.documentCount()).toBe(0);
  });

  it("enriches search items with the owning kbId for citation jumps", async () => {
    const memory = new MemoryLexicalIndex();
    await memory.open();
    try {
      const doc: DocumentInput = {
        ...sampleDoc({ pageTitle: "项目手册" }),
        docId: "fedcba9876543210",
        kbId: "project",
        chunks: splitDocument("# 项目手册\n\n项目部署流程与回滚步骤说明。", {}),
      };
      await memory.replaceDocument(doc, "2026-12-20T00:00:00.000Z");
      const cfg = normalizeConfig({}).cfg;
      const res = await searchEvidenceHybrid({ index: memory, config: cfg }, "项目部署流程", {
        mode: "lexical",
        topK: 3,
      });
      expect(res.dto.items.length).toBeGreaterThan(0);
      expect(res.dto.items[0]?.docId).toBe("fedcba9876543210");
      expect(res.dto.items[0]?.kbId).toBe("project");
      expect(res.dto.items[0]?.sourceType).toBe("web");
    } finally {
      memory.close();
    }
  });
});
