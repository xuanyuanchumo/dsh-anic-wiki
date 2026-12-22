/**
 * 文档导入服务：路径守卫 → 读取/哈希 → 文本抽取 → 切块 → 单事务替换 → 事件。
 * 职责：幂等导入（相同 sha unchanged）、两阶段 plan/execute 供后台任务分批执行、索引版本变化。
 * 边界：文件只读允许根内普通文件；网页仅经宿主可选 webFetch（不直接联网）；docx/pdf 无提取器时显式不支持。
 * 失败模式：越界/超限/格式不支持/冲突均抛 DomainError；索引失败不写 raw 指针。
 * 质量属性：FR-01/03/04/24、UP-01、REL-01、SEC-02。
 */
import path from "node:path";
import type { AnicWikiConfig } from "../config";
import type { ActivityEvent } from "../contracts/events";
import type {
  DocumentExtractor,
  DocumentInput,
  DocumentSourceMeta,
  DocumentSourceType,
  LexicalIndex,
} from "../contracts/ports";
import { DomainError } from "../contracts/errors";
import { CHUNK_MAX_CHARS, CHUNK_MIN_CHARS } from "../contracts/constants";
import { sha256Hex } from "../core/hash";
import { splitDocument } from "../core/chunk";
import { cleanKnowledgeText } from "../core/knowledge-clean";
import { redactSecrets } from "../core/redact";
import { assertImportActive, readImportFile } from "./import-signal";
import { applyDocxParagraphAnchors, applyPdfPageAnchors } from "../core/document-anchors";
import { DEFAULT_KB_ID } from "../shared/knowledge-bases";
import type { FileGuard } from "../stores/file-guard";
import type {
  ImportFormat,
  ImportPlan,
  ImportResult,
  PreparedImport,
  WebFetcher,
} from "./import-types";
import {
  planSyntheticImportWith,
  planUrlImportWith,
  resolveImportKbId,
  type ExtendedImportPlanContext,
} from "./import-plans";
import { scanWorkspaceBaseline, type WorkspaceBaseline } from "./workspace-scan";

export type {
  ImportFormat,
  ImportPlan,
  ImportResult,
  PreparedImport,
  WebFetcher,
} from "./import-types";
import { detectFormat, extractText, looksBinary } from "./import-text";

export { extractText } from "./import-text";

export interface ImportServiceDeps {
  index: LexicalIndex;
  guard: FileGuard;
  config: AnicWikiConfig;
  now: () => Date;
  emit?: (event: ActivityEvent) => void;
  onImported?: (info: ImportResult, realPath: string, context: { text: string }) => Promise<void>;
  /** 可选二进制文档提取适配器（docx/pdf）；缺省/不可用 → AW_IMPORT_UNSUPPORTED。 */
  extractor?: DocumentExtractor;
  /** 宿主可选 web.fetch 适配器；缺省 → 网页导入 AW_IMPORT_UNSUPPORTED（不直接联网）。 */
  webFetch?: WebFetcher;
  /** 当前工作区根目录（工作区事实基线扫描用）；缺省 process.cwd()。 */
  workspaceDir?: string;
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
    /** 本次调用的工作区根（优先于 deps.workspaceDir / process.cwd）；相对路径按此解析。 */
    workspaceDir?: string;
    /** 可选协作取消信号：在读取/提取前后检查并传给 fs.readFile。 */
    signal?: AbortSignal;
  }): Promise<ImportPlan> {
    const signal = input.signal;
    assertImportActive(signal, "导入");
    const kbId = resolveImportKbId(this.deps.config, input.kbId);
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
    // 相对路径按当前工作区解析（工具契约：相对当前工作目录），绝对路径交由 FileGuard 校验
    const requestedPath = path.isAbsolute(input.path)
      ? input.path
      : path.resolve(input.workspaceDir ?? this.deps.workspaceDir ?? process.cwd(), input.path);
    const { realPath } = await this.deps.guard.resolveReadable(requestedPath, {
      maxBytes: this.deps.config.evidence.maxSourceBytes,
    });
    const bytes = await readImportFile(realPath, signal);
    const sha256 = sha256Hex(bytes);
    const docId = sha256Hex(realPath).slice(0, 16);
    const sourceName = path.basename(realPath);
    const existing = await this.deps.index.getDocument(docId);
    if (
      existing &&
      existing.sourcePath !== realPath &&
      existing.sourcePath !== `snapshot:${docId}`
    ) {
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
        sourceType: "file",
        sourceMeta: {},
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
      sourceType: "file",
      sourceMeta: {},
    };
  }

  /** 网页导入计划（实现委托 import-plans，保持单文件 ≤400 行）。 */
  async planUrlImport(input: {
    url: string;
    replace?: boolean;
    kbId?: string;
    signal?: AbortSignal;
  }): Promise<ImportPlan> {
    return planUrlImportWith(this.extendedCtx(), input);
  }

  /** 合成文本导入计划（工作区事实基线等）。 */
  async planSyntheticImport(input: {
    docId: string;
    sourceName: string;
    sourcePath: string;
    sourceType: DocumentSourceType;
    sourceMeta: DocumentSourceMeta;
    text: string;
    kbId?: string;
    replace?: boolean;
  }): Promise<ImportPlan> {
    return planSyntheticImportWith(this.extendedCtx(), input);
  }

  /** 扫描当前工作区生成 workspace_scan 事实基线证据计划（默认落 project 库，仍走正常编译审批）。 */
  async planWorkspaceBaseline(
    options: { workspaceDir?: string } = {},
  ): Promise<{ plan: ImportPlan; baseline: WorkspaceBaseline }> {
    const baseline = await scanWorkspaceBaseline(
      this.deps.guard,
      options.workspaceDir ?? this.deps.workspaceDir ?? process.cwd(),
      this.deps.now().toISOString(),
    );
    const plan = await this.planSyntheticImport({
      docId: baseline.docId,
      sourceName: baseline.sourceName,
      sourcePath: baseline.sourcePath,
      sourceType: "workspace_scan",
      sourceMeta: baseline.sourceMeta,
      text: baseline.text,
      kbId: "project",
      replace: true,
    });
    return { plan, baseline };
  }

  /** 只读探测当前工作区基线（不导入、不抛错；无可用工作区或扫描失败返回 undefined）。 */
  async peekWorkspaceBaseline(workspaceDir?: string): Promise<WorkspaceBaseline | undefined> {
    try {
      return await scanWorkspaceBaseline(
        this.deps.guard,
        workspaceDir ?? this.deps.workspaceDir ?? process.cwd(),
        this.deps.now().toISOString(),
      );
    } catch {
      return undefined;
    }
  }

  private extendedCtx(): ExtendedImportPlanContext {
    return {
      index: this.deps.index,
      config: this.deps.config,
      now: this.deps.now,
      ...(this.deps.webFetch ? { webFetch: this.deps.webFetch } : {}),
      emit: (event) => this.emit(event),
    };
  }

  /** 阶段二：抽取/分块/单事务写入索引/raw 指针/事件；可在后台任务中执行。 */
  async executeImport(
    plan: PreparedImport,
    options: { signal?: AbortSignal } = {},
  ): Promise<ImportResult> {
    const signal = options.signal;
    const rawText = plan.preprocessedText ?? (await this.extractDocumentText(plan, signal));
    assertImportActive(signal, "导入");
    const text = cleanKnowledgeText(redactSecrets(rawText)).text;
    if (!text) {
      throw new DomainError(
        "AW_IMPORT_UNSUPPORTED",
        `${plan.sourceName} 清洗后内容为空`,
        "确认文档包含有效文本后重新导入",
      );
    }
    const drafts = splitDocument(text, { max: CHUNK_MAX_CHARS, min: CHUNK_MIN_CHARS });
    const doc: DocumentInput = {
      docId: plan.docId,
      sourcePath: plan.realPath,
      sourceName: plan.sourceName,
      sha256: plan.sha256,
      byteSize: plan.byteSize,
      chunks: drafts,
      kbId: plan.kbId,
      sourceType: plan.sourceType,
      sourceMeta: plan.sourceMeta,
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
      sourceType: plan.sourceType,
      sourceMeta: plan.sourceMeta,
    };
    if (this.deps.onImported) await this.deps.onImported(result, plan.realPath, { text });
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

  private async extractDocumentText(plan: PreparedImport, signal?: AbortSignal): Promise<string> {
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

  async importDocument(input: {
    path: string;
    format?: ImportFormat;
    replace?: boolean;
    kbId?: string;
    workspaceDir?: string;
    signal?: AbortSignal;
  }): Promise<ImportResult> {
    const plan = await this.planImport(input);
    if (plan.kind === "unchanged") return plan.result;
    return this.executeImport(plan, input.signal ? { signal: input.signal } : {});
  }

  async importUrl(input: {
    url: string;
    replace?: boolean;
    kbId?: string;
    signal?: AbortSignal;
  }): Promise<ImportResult> {
    const plan = await this.planUrlImport(input);
    if (plan.kind === "unchanged") return plan.result;
    return this.executeImport(plan, input.signal ? { signal: input.signal } : {});
  }

  private emit(event: Record<string, unknown>): void {
    if (this.deps.emit)
      this.deps.emit({ ts: this.deps.now().toISOString(), ...event } as ActivityEvent);
  }
}
