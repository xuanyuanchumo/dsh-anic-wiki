/**
 * Phase 2B 文档锚点单测：PDF 换页符 → Page 标题、DOCX 段落 ¶N 锚点、Word Heading 样式保留与导入接线。
 */
import { afterEach, describe, expect, it } from "vite-plus/test";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";
import { applyDocxParagraphAnchors, applyPdfPageAnchors } from "../../src/core/document-anchors";
import { extractDocxBuiltin, wordXmlToStructuredText } from "../../src/adapters/docx-builtin";
import { ImportService } from "../../src/engines/import-service";
import { MemoryLexicalIndex } from "../../src/adapters/memory-lexical-index";
import { FileGuard } from "../../src/stores/file-guard";
import { normalizeConfig } from "../../src/config";
import type { DocumentExtractor } from "../../src/contracts/ports";

const tempDirs: string[] = [];

async function tempDir(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-anchors-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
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

describe("document anchors", () => {
  it("converts PDF form feeds into continuous Page headings and skips empty pages", () => {
    expect(applyPdfPageAnchors("第一页内容\f\f\f第四页内容\f")).toBe(
      "## Page 1\n\n第一页内容\n\n## Page 4\n\n第四页内容",
    );
    expect(applyPdfPageAnchors("")).toBe("");
    expect(applyPdfPageAnchors("\f\f")).toBe("");
  });

  it("prefixes DOCX paragraphs with paragraph anchors while keeping Markdown headings", () => {
    expect(applyDocxParagraphAnchors("# 标题\n第一段\n\n第二段")).toBe(
      "# 标题\n\n¶2 第一段\n\n¶3 第二段",
    );
    expect(applyDocxParagraphAnchors("")).toBe("");
  });

  it("preserves Word Heading styles as Markdown headings in builtin DOCX extraction", async () => {
    const xml = [
      "<w:document><w:body>",
      '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>安装指南</w:t></w:r></w:p>',
      "<w:p><w:r><w:t>第一步：准备环境</w:t></w:r></w:p>",
      '<w:p><w:pPr><w:outlineLvl w:val="1"/></w:pPr><w:r><w:t>子步骤</w:t></w:r></w:p>',
      "</w:body></w:document>",
    ].join("");
    expect(wordXmlToStructuredText(xml)).toBe("# 安装指南\n第一步：准备环境\n## 子步骤");
    const dir = await tempDir();
    const file = path.join(dir, "guide.docx");
    await fs.writeFile(file, makeZip([{ name: "word/document.xml", data: xml, deflate: true }]));
    expect(await extractDocxBuiltin(file)).toEqual({
      ok: true,
      text: "# 安装指南\n第一步：准备环境\n## 子步骤",
      tool: "builtin-docx",
    });
  });

  it("wires PDF page headings and DOCX paragraph anchors through ImportService", async () => {
    const dir = await tempDir();
    const index = new MemoryLexicalIndex();
    await index.open();
    const extractor: DocumentExtractor = {
      kind: "subprocess",
      available: true,
      canExtract: () => true,
      extract: async ({ format }) =>
        format === "pdf"
          ? { ok: true, text: "第一页内容\f\f第二页正文中的更多内容", tool: "pdftotext" }
          : { ok: true, text: "# 标题\n正文段落内容用于测试锚点", tool: "pandoc" },
    };
    const svc = new ImportService({
      index,
      guard: new FileGuard([dir]),
      config: normalizeConfig({}).cfg,
      now: () => new Date("2026-12-20T00:00:00.000Z"),
      extractor,
    });
    const pdf = path.join(dir, "paper.pdf");
    const docx = path.join(dir, "manual.docx");
    await fs.writeFile(pdf, "%PDF-1.7");
    await fs.writeFile(docx, "PK");
    const pdfRes = await svc.importDocument({ path: pdf });
    const pdfChunks = await index.listChunks(pdfRes.docId);
    expect(pdfChunks.map((c) => c.headingPath)).toEqual(["H2 Page 1", "H2 Page 3"]);
    expect(pdfChunks[0]!.content).toContain("第一页内容");
    expect(pdfChunks[1]!.content).toContain("## Page 3");
    expect(pdfChunks[1]!.content).toContain("第二页正文中的更多内容");

    const docxRes = await svc.importDocument({ path: docx });
    const docxChunks = await index.listChunks(docxRes.docId);
    expect(docxChunks[0]!.headingPath).toBe("H1 标题");
    expect(docxChunks[0]!.content).toContain("## 标题".replace("##", "#"));
    expect(docxChunks[0]!.content).toContain("¶2 正文段落内容用于测试锚点");
  });
});
