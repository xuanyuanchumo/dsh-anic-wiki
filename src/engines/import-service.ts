/**
 * 文档导入服务：路径守卫 → 读取/哈希 → 文本抽取 → 切块 → 单事务替换 → 事件。
 * 职责：幂等导入（相同 sha unchanged）、两阶段 plan/execute 供后台任务分批执行、索引版本变化。
 * 边界：只读允许根内普通文件；不联网；docx/pdf 无提取器时显式不支持。
 * 失败模式：越界/超限/格式不支持/冲突均抛 DomainError；索引失败不写 raw 指针。
 * 质量属性：FR-01/03/04/24、UP-01、REL-01、SEC-02。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import type { AnicWikiConfig } from "../config";
import type { ActivityEvent } from "../contracts/events";
import type { DocumentExtractor, DocumentInput, LexicalIndex } from "../contracts/ports";
import { DomainError } from "../contracts/errors";
import { CHUNK_MAX_CHARS, CHUNK_MIN_CHARS } from "../contracts/constants";
import { sha256Hex } from "../core/hash";
import { splitDocument } from "../core/chunk";
import {
  DEFAULT_KB_ID,
  buildKnowledgeBaseDescriptors,
  isKnownKnowledgeBaseId,
  normalizeKnowledgeBaseId,
} from "../shared/knowledge-bases";
import type { FileGuard } from "../stores/file-guard";

export type ImportFormat = "auto" | "md" | "txt" | "json" | "yaml" | "docx" | "pdf";

export interface ImportResult {
  docId: string;
  sourceName: string;
  chunks: number;
  indexed: boolean;
  sha256: string;
  outcome: "imported" | "replaced" | "unchanged";
  degraded: boolean;
  /** 文档所属知识库。 */
  kbId: string;
}

/** 已通过守卫与幂等/冲突检查、可执行（同步或后台）的导入计划。 */
export interface PreparedImport {
  kind: "ready";
  format: Exclude<ImportFormat, "auto">;
  realPath: string;
  sourceName: string;
  bytes: Uint8Array;
  sha256: string;
  docId: string;
  byteSize: number;
  existing: boolean;
  replace: boolean;
  /** 目标知识库（已校验在注册表内）。 */
  kbId: string;
}

export type ImportPlan = { kind: "unchanged"; result: ImportResult } | PreparedImport;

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

function detectFormat(input: ImportFormat, fileName: string): Exclude<ImportFormat, "auto"> {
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

export interface ImportServiceDeps {
  index: LexicalIndex;
  guard: FileGuard;
  config: AnicWikiConfig;
  now: () => Date;
  emit?: (event: ActivityEvent) => void;
  onImported?: (info: ImportResult, realPath: string) => Promise<void>;
  /** 可选二进制文档提取适配器（docx/pdf）；缺省/不可用 → AW_IMPORT_UNSUPPORTED。 */
  extractor?: DocumentExtractor;
}

export class ImportService {
  private version = 0;

  constructor(private readonly deps: ImportServiceDeps) {}

  get indexVersion(): number {
    return this.version;
  }

  /** 阶段一：格式/路径/大小/哈希幂等与冲突检查；返回 unchanged 或可执行计划（不写索引）。 */
  async planImport(input: {
    path: string;
    format?: ImportFormat;
    replace?: boolean;
    kbId?: string;
  }): Promise<ImportPlan> {
    const descriptors = buildKnowledgeBaseDescriptors(this.deps.config.knowledgeBases.custom);
    const kbId = this.resolveKbId(input.kbId, descriptors);
    const format = detectFormat(input.format ?? "auto", input.path);
    if (format === "docx" || format === "pdf") {
      const can =
        this.deps.extractor?.canExtract?.(format) ?? this.deps.extractor?.available ?? false;
      if (!can) {
        throw new DomainError(
          "AW_IMPORT_UNSUPPORTED",
          `${format} 需要可选 DocumentExtractor 适配器（宿主 subprocess 不可用）`,
          "转成 md/txt 后导入，或在 DSH 宿主启用 subprocess 并安装 pandoc/pdftotext",
        );
      }
    }
    const { realPath } = await this.deps.guard.resolveReadable(input.path, {
      maxBytes: this.deps.config.evidence.maxSourceBytes,
    });
    const bytes = await fs.readFile(realPath);
    const sha256 = sha256Hex(bytes);
    const docId = sha256Hex(realPath).slice(0, 16);
    const sourceName = path.basename(realPath);
    const existing = await this.deps.index.getDocument(docId);
    if (existing && existing.sourcePath !== realPath) {
      throw new DomainError(
        "AW_STORE_CORRUPT",
        "docId 与已有文档路径冲突",
        "检查证据索引或使用独立数据目录重新导入",
      );
    }
    const existingKbId = existing?.kbId ?? DEFAULT_KB_ID;
    const kbChanged = existing !== undefined && existingKbId !== kbId;
    if (existing && existing.sha256 === sha256 && !kbChanged) {
      const res: ImportResult = {
        docId,
        sourceName,
        chunks: existing.chunkCount,
        indexed: true,
        sha256,
        outcome: "unchanged",
        degraded: false,
        kbId,
      };
      this.emit({
        type: "ingest",
        docId,
        chunks: existing.chunkCount,
        outcome: "unchanged",
        reason: "same_sha",
        contentHash: sha256.slice(0, 16),
        kbId,
      });
      return { kind: "unchanged", result: res };
    }
    if (existing && input.replace === false && existing.sha256 !== sha256) {
      throw new DomainError(
        "AW_BAD_REQUEST",
        "文档内容已变化且 replace=false（即使目标知识库不同也需显式覆盖）",
        "启用 replace 或删除旧文档后重试",
      );
    }
    return {
      kind: "ready",
      format,
      realPath,
      sourceName,
      bytes,
      sha256,
      docId,
      byteSize: bytes.byteLength,
      existing: Boolean(existing),
      replace: input.replace !== false,
      kbId,
    };
  }

  private resolveKbId(
    requested: string | undefined,
    descriptors: ReturnType<typeof buildKnowledgeBaseDescriptors>,
  ): string {
    const fallback =
      normalizeKnowledgeBaseId(this.deps.config.knowledgeBases.defaultWrite) ?? DEFAULT_KB_ID;
    const safeFallback = isKnownKnowledgeBaseId(descriptors, fallback) ? fallback : DEFAULT_KB_ID;
    if (requested === undefined || requested.trim() === "") return safeFallback;
    const normalized = normalizeKnowledgeBaseId(requested);
    if (!normalized || !isKnownKnowledgeBaseId(descriptors, normalized)) {
      throw new DomainError(
        "AW_BAD_REQUEST",
        `未知知识库：${requested.slice(0, 40)}`,
        "使用 general/experience/project 或配置中声明的自定义知识库 ID",
      );
    }
    return normalized;
  }

  /** 阶段二：抽取/分块/单事务写入索引/raw 指针/事件；可在后台任务中执行。 */
  async executeImport(plan: PreparedImport): Promise<ImportResult> {
    const text = await this.extractDocumentText(plan);
    const drafts = splitDocument(text, { max: CHUNK_MAX_CHARS, min: CHUNK_MIN_CHARS });
    const doc: DocumentInput = {
      docId: plan.docId,
      sourcePath: plan.realPath,
      sourceName: plan.sourceName,
      sha256: plan.sha256,
      byteSize: plan.byteSize,
      chunks: drafts,
      kbId: plan.kbId,
    };
    const importedAt = this.deps.now().toISOString();
    await this.deps.index.replaceDocument(doc, importedAt);
    this.version += 1;
    const outcome: ImportResult["outcome"] = plan.existing ? "replaced" : "imported";
    const result: ImportResult = {
      docId: plan.docId,
      sourceName: plan.sourceName,
      chunks: drafts.length,
      indexed: true,
      sha256: plan.sha256,
      outcome,
      degraded: false,
      kbId: plan.kbId,
    };
    if (this.deps.onImported) await this.deps.onImported(result, plan.realPath);
    this.emit({
      type: "ingest",
      docId: plan.docId,
      chunks: drafts.length,
      outcome,
      reason: plan.existing ? "content_changed" : "new",
      contentHash: plan.sha256.slice(0, 16),
      kbId: plan.kbId,
    });
    return result;
  }

  private async extractDocumentText(plan: PreparedImport): Promise<string> {
    if (plan.format === "docx" || plan.format === "pdf") {
      const extractor = this.deps.extractor;
      if (!extractor) {
        throw new DomainError(
          "AW_IMPORT_UNSUPPORTED",
          `${plan.format} 需要可选 DocumentExtractor 适配器（宿主 subprocess 不可用）`,
          "转成 md/txt 后导入，或在 DSH 宿主启用 subprocess 并安装 pandoc/pdftotext",
        );
      }
      const can = extractor.canExtract?.(plan.format) ?? extractor.available;
      if (!can) {
        throw new DomainError(
          "AW_IMPORT_UNSUPPORTED",
          `${plan.format} 需要可选 DocumentExtractor 适配器（宿主 subprocess 不可用）`,
          "转成 md/txt 后导入，或在 DSH 宿主启用 subprocess 并安装 pandoc/pdftotext",
        );
      }
      let out;
      try {
        out = await extractor.extract({
          format: plan.format,
          realPath: plan.realPath,
          sourceName: plan.sourceName,
        });
      } catch (err) {
        const reason = (err instanceof Error ? err.message : String(err)).slice(0, 120);
        throw new DomainError(
          "AW_IMPORT_UNSUPPORTED",
          `${plan.sourceName} 提取失败：${reason}`,
          "安装 pandoc/pdftotext，或转成 md/txt 后导入",
        );
      }
      if (!out.ok) {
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
      return text;
    }
    return extractText(
      new TextDecoder("utf-8", { fatal: false }).decode(plan.bytes),
      plan.format,
      plan.sourceName,
    );
  }

  async importDocument(input: {
    path: string;
    format?: ImportFormat;
    replace?: boolean;
    kbId?: string;
  }): Promise<ImportResult> {
    const plan = await this.planImport(input);
    if (plan.kind === "unchanged") return plan.result;
    return this.executeImport(plan);
  }

  private emit(event: Record<string, unknown>): void {
    if (this.deps.emit)
      this.deps.emit({ ts: this.deps.now().toISOString(), ...event } as ActivityEvent);
  }
}
