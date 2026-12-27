/**
 * 导入文本抽取：按来源格式分派二进制适配器提取（docx/pdf）或纯文本解码，并附加页/段落锚点。
 * 边界：不读写索引、不决定路径与权限；仅消费已通过 FileGuard 的 PreparedImport。
 * 失败模式：适配器缺失/失败/空结果/疑似二进制均抛 DomainError；取消原样抛出 Abort 语义。
 * 质量属性：FR-03/04/24、UP-01、SEC-02、MNT-01。
 */
import type { DocumentExtractor } from "../contracts/ports";
import { DomainError } from "../contracts/errors";
import { applyDocxParagraphAnchors, applyPdfPageAnchors } from "../core/document-anchors";
import { assertImportActive } from "./import-signal";
import type { PreparedImport } from "./import-types";
import { extractText, looksBinary } from "./import-text";

function extractorUnsupported(plan: PreparedImport): DomainError {
  return new DomainError(
    "AW_IMPORT_UNSUPPORTED",
    `${plan.format} 需要可选 DocumentExtractor 适配器（宿主 subprocess 不可用）`,
    "转成 md/txt 后导入，或在 DSH 宿主启用 subprocess 并安装 pandoc/pdftotext",
  );
}

export async function extractImportText(
  plan: PreparedImport,
  extractor: DocumentExtractor | undefined,
  signal?: AbortSignal,
): Promise<string> {
  if (plan.format === "docx" || plan.format === "pdf") {
    if (!extractor) throw extractorUnsupported(plan);
    const can = extractor.canExtract?.(plan.format) ?? extractor.available;
    if (!can) throw extractorUnsupported(plan);
    let out;
    try {
      out = await extractor.extract({
        format: plan.format,
        realPath: plan.realPath,
        sourceName: plan.sourceName,
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      assertImportActive(signal, `${plan.sourceName} 提取`);
      const reason = (err instanceof Error ? err.message : String(err)).slice(0, 120);
      throw new DomainError(
        "AW_IMPORT_UNSUPPORTED",
        `${plan.sourceName} 提取失败：${reason}`,
        "安装 pandoc/pdftotext，或转成 md/txt 后导入",
      );
    }
    if (!out.ok) {
      assertImportActive(signal, `${plan.sourceName} 提取`);
      throw new DomainError(
        "AW_IMPORT_UNSUPPORTED",
        `${plan.sourceName} 提取失败（${out.reason}）`,
        "安装 pandoc/pdftotext，或转成 md/txt 后导入",
      );
    }
    const text = out.text.trim();
    if (!text) {
      throw new DomainError(
        "AW_IMPORT_UNSUPPORTED",
        `${plan.sourceName} 提取结果为空`,
        "确认文档包含可提取文本（扫描版 PDF 不在支持范围），或转成 md/txt 后导入",
      );
    }
    if (plan.format === "pdf") return applyPdfPageAnchors(text) || text;
    if (plan.format === "docx") return applyDocxParagraphAnchors(text) || text;
    return text;
  }
  if (looksBinary(plan.bytes)) {
    throw new DomainError(
      "AW_IMPORT_UNSUPPORTED",
      `${plan.sourceName} 看起来是二进制文件，不能按纯文本导入`,
      "改用文档/代码文本文件，或先转换为 md/txt 后导入",
    );
  }
  return extractText(
    new TextDecoder("utf-8", { fatal: false }).decode(plan.bytes),
    plan.format,
    plan.sourceName,
  );
}
