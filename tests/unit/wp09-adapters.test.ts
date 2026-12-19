/**
 * WP-09 可选适配器单测：subprocess 文档提取（docx/pdf）、NoneVectorLane、EmbeddingVectorLane 与 ImportService 接线。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { normalizeConfig } from "../../src/config";
import { createSubprocessExtractor } from "../../src/adapters/extract-subprocess";
import { createNoneVectorLane, NoneVectorLane } from "../../src/adapters/none-vector-lane";
import {
  cosineSimilarity,
  createEmbeddingVectorLane,
  EmbeddingVectorLane,
} from "../../src/adapters/embedding-lane";
import { ImportService } from "../../src/engines/import-service";
import { MemoryLexicalIndex } from "../../src/adapters/memory-lexical-index";
import { FileGuard } from "../../src/stores/file-guard";
import type { DocumentExtractor } from "../../src/contracts/ports";
import type { HostLogger } from "../../src/host/ctx-get";

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-wp09-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0))
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
});

interface SpawnResult {
  syncError?: Error;
  reject?: Error;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  collectedShape?: "reader" | "text";
}

function makeSubprocessCtx(results: SpawnResult[]) {
  const calls: Array<Record<string, any>> = [];
  const warnings: string[] = [];
  const services: Record<string, unknown> = {
    subprocess: {
      spawn: (spec: Record<string, any>) => {
        calls.push(spec);
        const result = results.shift() ?? {};
        if (result.syncError) throw result.syncError;
        const stdout =
          result.collectedShape === "text"
            ? { text: result.stdout ?? "" }
            : {
                readFrom: (offset: number) => ({ text: offset === 0 ? (result.stdout ?? "") : "" }),
              };
        const stderr = {
          readFrom: (offset: number) => ({ text: offset === 0 ? (result.stderr ?? "") : "" }),
        };
        return {
          done: result.reject
            ? Promise.reject(result.reject)
            : Promise.resolve({ exitCode: result.exitCode ?? 0 }),
          terminate: () => undefined,
          collected: { stdout, stderr },
        };
      },
    },
  };
  return {
    ctx: { get: (name: string) => services[name] },
    logger: { warn: (m: string) => warnings.push(m) } satisfies HostLogger,
    calls,
    warnings,
  };
}

describe("subprocess document extractor", () => {
  it("reports unavailable without host subprocess but keeps builtin docx fallback", async () => {
    const extractor = createSubprocessExtractor({ get: () => undefined });
    expect(extractor.kind).toBe("subprocess");
    expect(extractor.available).toBe(false);
    expect(extractor.canExtract("docx")).toBe(true);
    expect(extractor.canExtract("pdf")).toBe(false);
    expect(
      await extractor.extract({ format: "docx", realPath: "/tmp/a.docx", sourceName: "a.docx" }),
    ).toEqual({ ok: false, reason: "docx_builtin_unreadable" });
    expect(
      await extractor.extract({ format: "pdf", realPath: "/tmp/a.pdf", sourceName: "a.pdf" }),
    ).toEqual({ ok: false, reason: "subprocess_unavailable" });
  });

  it("tries pandoc then textutil for docx and never uses a shell", async () => {
    const fake = makeSubprocessCtx([
      { exitCode: 1, stderr: "pandoc missing\n" },
      { exitCode: 0, stdout: "DOCX 提取文本\n" },
    ]);
    const extractor = createSubprocessExtractor(fake.ctx, fake.logger);
    expect(extractor.available).toBe(true);
    const res = await extractor.extract({
      format: "docx",
      realPath: "/allowed/docs/a.docx",
      sourceName: "a.docx",
    });
    expect(res).toEqual({ ok: true, text: "DOCX 提取文本", tool: "textutil" });
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[0]).toMatchObject({
      argv: ["pandoc", "-t", "plain", "--wrap=none", "/allowed/docs/a.docx"],
      cwd: "/allowed/docs",
      stdio: {
        stdin: "ignore",
        stdout: { maxBytes: 20 * 1024 * 1024 },
        stderr: { maxBytes: 4096 },
      },
      graceMs: 1000,
    });
    expect(fake.calls[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(fake.calls[1]?.argv).toEqual([
      "textutil",
      "-convert",
      "txt",
      "-stdout",
      "/allowed/docs/a.docx",
    ]);
  });

  it("falls back across pdf tools and reports bounded failure reasons", async () => {
    const fake = makeSubprocessCtx([
      { exitCode: 0, stdout: "" },
      { exitCode: 0, stdout: "PDF 文本", collectedShape: "text" },
    ]);
    const extractor = createSubprocessExtractor(fake.ctx, fake.logger);
    const ok = await extractor.extract({
      format: "pdf",
      realPath: "/allowed/a.pdf",
      sourceName: "a.pdf",
    });
    expect(ok).toEqual({ ok: true, text: "PDF 文本", tool: "pdftotext" });
    expect(fake.calls[0]?.argv).toEqual(["pdftotext", "-layout", "/allowed/a.pdf", "-"]);
    expect(fake.calls[1]?.argv).toEqual(["pdftotext", "/allowed/a.pdf", "-"]);

    const failedFake = makeSubprocessCtx([
      { syncError: new Error("ENOENT pdftotext") },
      { reject: new Error("killed") },
    ]);
    const failed = createSubprocessExtractor(failedFake.ctx, failedFake.logger);
    const failRes = await failed.extract({
      format: "pdf",
      realPath: "/allowed/a.pdf",
      sourceName: "a.pdf",
    });
    expect(failRes).toEqual({ ok: false, reason: "pdftotext_error:killed" });
    expect(failedFake.warnings[0]).toContain("pdf 提取不可用");
    expect(failedFake.warnings[0]).toContain("killed");

    const unsupported = await failed.extract({
      format: "odt" as "docx",
      realPath: "/allowed/a.odt",
      sourceName: "a.odt",
    });
    expect(unsupported).toEqual({ ok: false, reason: "unsupported_format" });
  });
});

describe("vector lane adapters", () => {
  it("none lane returns empty results with a reason and never throws", async () => {
    const lane = new NoneVectorLane("no_embedding_provider");
    expect(lane.kind).toBe("none");
    expect(lane.reason).toBe("no_embedding_provider");
    expect(await lane.search("任意查询", 5)).toEqual([]);
    expect(createNoneVectorLane().reason).toBe("disabled");
  });

  it("computes cosine similarity with dimension/zero guards", () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBe(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
    expect(cosineSimilarity([1, 2], [1])).toBe(0);
    expect(cosineSimilarity([0, 0], [1, 0])).toBe(0);
    expect(cosineSimilarity([], [])).toBe(0);
    expect(cosineSimilarity([Number.NaN, 1], [1, 1])).toBe(0);
    expect(cosineSimilarity([1, 1], [1, 1])).toBeCloseTo(1);
  });

  it("embeds, caches, filters and sorts chunks; isolates embed/source errors", async () => {
    const vectors: Record<string, number[] | null> = {
      query: [1, 0],
      "chunk a": [1, 0.1],
      "chunk b": [0, 1],
      "chunk c": [1, 1],
      "chunk bad": null,
    };
    const embedCalls: string[] = [];
    const source = {
      listChunks: async () => [
        { docId: "d2", chunkId: 1, content: "chunk b" },
        { docId: "d1", chunkId: 0, content: "chunk a" },
        { docId: "d3", chunkId: 0, content: "chunk c" },
        { docId: "dbad", chunkId: 0, content: "chunk bad" },
      ],
    };
    const lane = createEmbeddingVectorLane({
      embed: async (text) => {
        embedCalls.push(text);
        if (text === "explode") throw new Error("boom");
        return vectors[text];
      },
      source,
      minScore: 0.5,
    });
    expect(lane.kind).toBe("embedding");
    const hits = await lane.search("query", 2);
    expect(hits.map((h) => `${h.docId}#${h.chunkId}`)).toEqual(["d1#0", "d3#0"]);
    expect(hits[0]!.score).toBeCloseTo(0.995);
    const callsAfterFirst = embedCalls.length;
    const again = await lane.search("query", 5);
    expect(again).toHaveLength(2);
    expect(embedCalls.length).toBeLessThan(callsAfterFirst + 5);
    expect(embedCalls.filter((text) => text === "chunk a")).toHaveLength(1); // 片段命中缓存
    lane.invalidate();
    await lane.search("query", 1);
    expect(embedCalls.filter((text) => text === "chunk a")).toHaveLength(2);

    expect(await lane.search("", 2)).toEqual([]);
    expect(await lane.search("query", 0)).toEqual([]);
    expect(await lane.search("explode", 2)).toEqual([]);
    expect(await lane.search("unknown", 2)).toEqual([]);

    const brokenSource = createEmbeddingVectorLane({
      embed: async () => [1, 0],
      source: {
        listChunks: async () => {
          throw new Error("db down");
        },
      },
    });
    expect(await brokenSource.search("q", 2)).toEqual([]);
    const limited = new EmbeddingVectorLane({
      embed: async (text) => (text === "q" ? [1, 0] : [1, 0]),
      source,
      maxChunks: 1,
    });
    expect(await limited.search("q", 10)).toHaveLength(1);
  });
});

describe("import service binary extractor wiring", () => {
  it("imports docx/pdf via DocumentExtractor and maps failures to AW_IMPORT_UNSUPPORTED", async () => {
    const dir = await tempDir();
    const guard = new FileGuard([dir]);
    const index = new MemoryLexicalIndex();
    await index.open();
    const config = normalizeConfig({}).cfg;
    let mode: "ok" | "fail" | "throw" | "empty" = "ok";
    const extractorCalls: string[] = [];
    const extractor: DocumentExtractor = {
      kind: "subprocess",
      available: true,
      extract: async (req) => {
        extractorCalls.push(req.format);
        if (mode === "throw") throw new Error("boom");
        if (mode === "fail") return { ok: false, reason: "pandoc_exit_1" };
        if (mode === "empty") return { ok: true, text: "   ", tool: "pandoc" };
        return { ok: true, text: "二进制文档提取文本内容", tool: "pandoc" };
      },
    };
    const svc = new ImportService({
      index,
      guard,
      config,
      now: () => new Date("2026-12-18T08:00:00.000Z"),
      extractor,
    });
    const docx = path.join(dir, "manual.docx");
    await fs.writeFile(docx, Buffer.from([0x50, 0x4b, 0x03, 0x04]));
    const res = await svc.importDocument({ path: docx });
    expect(res.outcome).toBe("imported");
    expect(res.chunks).toBeGreaterThan(0);
    expect(extractorCalls).toEqual(["docx"]);
    const found = await index.search({ query: "提取文本", topK: 3 });
    expect(found.length).toBeGreaterThan(0);

    const pdf = path.join(dir, "paper.pdf");
    await fs.writeFile(pdf, Buffer.from("%PDF-1.7"));
    for (const next of ["fail", "throw", "empty"] as const) {
      mode = next;
      await expect(svc.importDocument({ path: pdf, replace: true })).rejects.toMatchObject({
        code: "AW_IMPORT_UNSUPPORTED",
      });
    }
    expect(extractorCalls).toEqual(["docx", "pdf", "pdf", "pdf"]);

    const md = path.join(dir, "plain.md");
    await fs.writeFile(md, "# 标题\n\n普通文本", "utf8");
    expect((await svc.importDocument({ path: md })).outcome).toBe("imported");
    expect(extractorCalls).toHaveLength(4);

    // 适配器不可用 → planImport 直接拒绝
    const unavailable = new ImportService({
      index,
      guard,
      config,
      now: () => new Date("2026-12-18T08:00:00.000Z"),
      extractor: {
        kind: "none",
        available: false,
        extract: async () => ({ ok: false, reason: "none" }),
      },
    });
    await expect(unavailable.importDocument({ path: docx })).rejects.toMatchObject({
      code: "AW_IMPORT_UNSUPPORTED",
    });
  });
});
