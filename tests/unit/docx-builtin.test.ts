/**
 * 内置 DOCX 提取单测：ZIP 解析、WordprocessingML 文本化、无 subprocess 回退与 ImportService 接线。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { normalizeConfig } from "../../src/config";
import { extractDocxBuiltin, wordXmlToText } from "../../src/adapters/docx-builtin";
import { createSubprocessExtractor } from "../../src/adapters/extract-subprocess";
import { ImportService } from "../../src/engines/import-service";
import { MemoryLexicalIndex } from "../../src/adapters/memory-lexical-index";
import { FileGuard } from "../../src/stores/file-guard";

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-docx-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

function makeZip(entries: Array<{ name: string; data: string; deflate?: boolean }>): Buffer {
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    const raw = Buffer.from(entry.data, "utf8");
    const body = entry.deflate ? deflateRawSync(raw) : raw;
    const method = entry.deflate ? 8 : 0;
    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    locals.push(local, body);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);
    offset += local.length + body.length;
  }
  const centralBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, centralBuf, eocd]);
}

const DOC_XML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  "<w:document><w:body>",
  "<w:p><w:r><w:t>第一段 &amp; 文本</w:t></w:r></w:p>",
  "<w:p><w:r><w:t>Second</w:t><w:tab/><w:t>&lt;tag&gt;</w:t></w:r></w:p>",
  "<w:p><w:r><w:t>第三段</w:t></w:r></w:p>",
  "</w:body></w:document>",
].join("");

describe("builtin docx extraction", () => {
  it("turns WordprocessingML paragraphs, tabs, breaks and entities into plain text", () => {
    const text = wordXmlToText(DOC_XML);
    expect(text).toBe("第一段 & 文本\nSecond\t<tag>\n第三段");
    expect(wordXmlToText("<w:p><w:r><w:t>a</w:t><w:br/><w:t>b</w:t></w:r></w:p>")).toBe("a\nb");
    expect(wordXmlToText("<w:p/>")).toBe("");
  });

  it("extracts stored and deflated docx archives", async () => {
    const dir = await tempDir();
    const stored = path.join(dir, "stored.docx");
    const deflated = path.join(dir, "deflated.docx");
    await fs.writeFile(stored, makeZip([{ name: "word/document.xml", data: DOC_XML }]));
    await fs.writeFile(
      deflated,
      makeZip([{ name: "word/document.xml", data: DOC_XML, deflate: true }]),
    );
    expect(await extractDocxBuiltin(stored)).toEqual({
      ok: true,
      text: "第一段 & 文本\nSecond\t<tag>\n第三段",
      tool: "builtin-docx",
    });
    expect(await extractDocxBuiltin(deflated)).toMatchObject({ ok: true, tool: "builtin-docx" });
  });

  it("reports bounded failures for missing or corrupt archives", async () => {
    const dir = await tempDir();
    const missingXml = path.join(dir, "missing.docx");
    const corrupt = path.join(dir, "corrupt.docx");
    await fs.writeFile(missingXml, makeZip([{ name: "word/styles.xml", data: "<x/>" }]));
    await fs.writeFile(corrupt, Buffer.from("not a zip"));
    expect(await extractDocxBuiltin(path.join(dir, "nope.docx"))).toEqual({
      ok: false,
      reason: "docx_builtin_unreadable",
    });
    expect(await extractDocxBuiltin(missingXml)).toEqual({
      ok: false,
      reason: "docx_builtin_missing_document_xml",
    });
    expect(await extractDocxBuiltin(corrupt)).toEqual({
      ok: false,
      reason: "docx_builtin_zip_unsupported",
    });
  });

  it("falls back to builtin docx when the host has no subprocess, while pdf stays unsupported", async () => {
    const dir = await tempDir();
    const file = path.join(dir, "manual.docx");
    const pdf = path.join(dir, "paper.pdf");
    await fs.writeFile(
      file,
      makeZip([{ name: "word/document.xml", data: DOC_XML, deflate: true }]),
    );
    await fs.writeFile(pdf, "%PDF-1.7", "utf8");
    const extractor = createSubprocessExtractor({ get: () => undefined });
    const ok = await extractor.extract({
      format: "docx",
      realPath: file,
      sourceName: "manual.docx",
    });
    expect(ok).toMatchObject({ ok: true, tool: "builtin-docx" });
    if (ok.ok) expect(ok.text).toContain("第一段 & 文本");

    const guard = new FileGuard([dir]);
    const index = new MemoryLexicalIndex();
    await index.open();
    const svc = new ImportService({
      index,
      guard,
      config: normalizeConfig({}).cfg,
      now: () => new Date("2026-12-19T00:00:00.000Z"),
      extractor,
    });
    const result = await svc.importDocument({ path: file });
    expect(result.outcome).toBe("imported");
    expect(result.chunks).toBeGreaterThan(0);
    await expect(svc.importDocument({ path: pdf })).rejects.toMatchObject({
      code: "AW_IMPORT_UNSUPPORTED",
    });
  });
});
