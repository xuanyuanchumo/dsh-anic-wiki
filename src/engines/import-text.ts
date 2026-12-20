/**
 * 文档导入的纯文本抽取与格式识别（从 import-service 拆出以控制文件规模）。
 * 职责：格式推断、JSON 扁平化、二进制启发式判定、文本格式抽取。
 * 边界：纯函数；不读写文件；二进制文件显式拒绝而非产生垃圾分块。
 * 失败模式：非法 JSON/二进制字节流抛 AW_IMPORT_UNSUPPORTED。
 * 质量属性：FR-01、FR-03、SEC-02、REL-04。
 */
import path from "node:path";
import { DomainError } from "../contracts/errors";
import type { ImportFormat } from "./import-types";

function flattenJson(value: unknown, prefix: string, out: string[]): void {
  if (Array.isArray(value)) {
    value.forEach((item, i) => flattenJson(item, `${prefix}[${i}]`, out));
  } else if (value !== null && typeof value === "object") {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      flattenJson(item, prefix ? `${prefix}.${key}` : key, out);
    }
  } else if (value !== null && value !== undefined) {
    const scalar =
      typeof value === "string" || typeof value === "number" || typeof value === "boolean"
        ? String(value)
        : JSON.stringify(value);
    out.push(`${prefix}: ${scalar}`);
  }
}

/** 判断字节流是否更像二进制文件：含 NUL，或采样中不可打印控制字节比例过高。 */
export function looksBinary(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, Math.min(bytes.length, 8192));
  if (sample.includes(0)) return true;
  if (sample.length === 0) return false;
  let control = 0;
  for (const b of sample) {
    if (b < 32 && b !== 9 && b !== 10 && b !== 11 && b !== 12 && b !== 13) control += 1;
  }
  return control / sample.length > 0.1;
}

/** 按格式抽取纯文本；失败抛 AW_IMPORT_UNSUPPORTED。 */
export function extractText(
  raw: string,
  format: Exclude<ImportFormat, "auto" | "docx" | "pdf">,
  fileName: string,
): string {
  if (format === "md") return raw;
  if (format === "txt" || format === "yaml") return raw;
  try {
    const parsed: unknown = JSON.parse(raw);
    const out: string[] = [];
    flattenJson(parsed, "", out);
    return out.join("\n");
  } catch {
    throw new DomainError(
      "AW_IMPORT_UNSUPPORTED",
      `${fileName} 不是合法 JSON`,
      "修正 JSON 或改用 txt/md 格式导入",
    );
  }
}

export function detectFormat(input: ImportFormat, fileName: string): Exclude<ImportFormat, "auto"> {
  if (input !== "auto") return input;
  const ext = path.extname(fileName).toLowerCase();
  if (ext === ".md" || ext === ".markdown") return "md";
  if (ext === ".txt") return "txt";
  if (ext === ".json") return "json";
  if (ext === ".yaml" || ext === ".yml") return "yaml";
  if (ext === ".docx") return "docx";
  if (ext === ".pdf") return "pdf";
  return "txt";
}
