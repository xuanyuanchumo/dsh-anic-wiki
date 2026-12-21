/**
 * 扩展导入计划（网页 URL / 合成文本基线）：从 import-service.ts 拆出以控制单文件规模。
 * 职责：解析知识库 → 预取/预处理 → 幂等/冲突判定 → 返回 PreparedImport/unchanged。
 * 边界：网页只经注入的 WebFetcher（宿主 ctx.web）抓取；合成导入不经文件读取。
 */
import type { AnicWikiConfig } from "../config";
import type { DocumentSourceMeta, DocumentSourceType, LexicalIndex } from "../contracts/ports";
import { DomainError } from "../contracts/errors";
import { canonicalJson, sha256Hex } from "../core/hash";
import {
  DEFAULT_KB_ID,
  buildKnowledgeBaseDescriptors,
  isKnownKnowledgeBaseId,
  normalizeKnowledgeBaseId,
} from "../shared/knowledge-bases";
import { normalizeDocumentSourceType, sanitizeSourceMeta } from "../shared/document-source";
import type { ImportPlan, ImportResult, WebFetcher } from "./import-types";
import { prepareWebDocument } from "./import-web";

export function resolveImportKbId(config: AnicWikiConfig, requested: string | undefined): string {
  const descriptors = buildKnowledgeBaseDescriptors(config.knowledgeBases.custom);
  const fallback = normalizeKnowledgeBaseId(config.knowledgeBases.defaultWrite) ?? DEFAULT_KB_ID;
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

export interface ExtendedImportPlanContext {
  index: LexicalIndex;
  config: AnicWikiConfig;
  now: () => Date;
  webFetch?: WebFetcher;
  emit?: (event: Record<string, unknown>) => void;
}

/** 网页导入计划：仅经宿主 webFetch 抓取并预处理 HTML/文本，不直接联网，不新增网络权限。 */
export async function planUrlImportWith(
  ctx: ExtendedImportPlanContext,
  input: { url: string; replace?: boolean; kbId?: string; signal?: AbortSignal },
): Promise<ImportPlan> {
  const kbId = resolveImportKbId(ctx.config, input.kbId);
  if (!ctx.webFetch) {
    throw new DomainError(
      "AW_IMPORT_UNSUPPORTED",
      "网页导入需要宿主可选的 ctx.web.fetch 能力（当前宿主未提供）",
      "转存为 md/txt 后本地导入，或在宿主启用 web fetch provider 后重试",
    );
  }
  const nowIso = ctx.now().toISOString();
  const web = await prepareWebDocument(ctx.webFetch, input.url, {
    maxSourceBytes: ctx.config.evidence.maxSourceBytes,
    nowIso,
    ...(input.signal ? { signal: input.signal } : {}),
  });
  const existing = await ctx.index.getDocument(web.docId);
  if (
    existing &&
    existing.sourcePath !== web.sourceUrl &&
    existing.sourcePath !== `snapshot:${web.docId}`
  ) {
    throw new DomainError(
      "AW_STORE_CORRUPT",
      "docId 与已有网页地址冲突",
      "检查证据索引或使用独立数据目录重新导入",
    );
  }
  const existingKbId = existing?.kbId ?? DEFAULT_KB_ID;
  const kbChanged = existing !== undefined && existingKbId !== kbId;
  if (existing && existing.sha256 === web.sha256 && !kbChanged) {
    const res: ImportResult = {
      docId: web.docId,
      sourceName: existing.sourceName,
      chunks: existing.chunkCount,
      indexed: true,
      sha256: web.sha256,
      outcome: "unchanged",
      degraded: false,
      kbId,
      sourceType: "web",
      sourceMeta: existing.sourceMeta ?? web.sourceMeta,
    };
    ctx.emit?.({
      type: "ingest",
      docId: web.docId,
      chunks: existing.chunkCount,
      outcome: "unchanged",
      reason: "same_sha",
      contentHash: web.sha256.slice(0, 16),
      kbId,
    });
    return { kind: "unchanged", result: res };
  }
  if (existing && input.replace === false && existing.sha256 !== web.sha256) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      "网页内容已变化且 replace=false",
      "启用 replace 或删除旧文档后重试",
    );
  }
  return {
    kind: "ready",
    format: "txt",
    realPath: web.sourceUrl,
    sourceName: web.sourceName,
    bytes: web.bytes,
    sha256: web.sha256,
    docId: web.docId,
    byteSize: web.bytes.byteLength,
    existing: Boolean(existing),
    replace: input.replace !== false,
    kbId,
    sourceType: "web",
    sourceMeta: web.sourceMeta,
    preprocessedText: web.text,
  };
}

/** 合成文本导入计划（工作区事实基线/未来会话复盘候选）：不经文件读取，来源元数据受控。 */
export async function planSyntheticImportWith(
  ctx: ExtendedImportPlanContext,
  input: {
    docId: string;
    sourceName: string;
    sourcePath: string;
    sourceType: DocumentSourceType;
    sourceMeta: DocumentSourceMeta;
    text: string;
    kbId?: string;
    replace?: boolean;
  },
): Promise<ImportPlan> {
  if (!/^[a-f0-9]{16}$/.test(input.docId)) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      "合成导入 docId 必须为 16 位十六进制",
      "使用内容/路径稳定哈希生成 docId",
    );
  }
  const kbId = resolveImportKbId(ctx.config, input.kbId);
  const text = input.text.trim();
  if (!text) {
    throw new DomainError(
      "AW_IMPORT_UNSUPPORTED",
      "合成导入文本为空",
      "检查工作区扫描结果或输入内容",
    );
  }
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength > ctx.config.evidence.maxSourceBytes) {
    throw new DomainError(
      "AW_IMPORT_TOO_LARGE",
      `合成导入 ${bytes.byteLength} 字节超过 maxSourceBytes=${ctx.config.evidence.maxSourceBytes}`,
      "缩减扫描文件清单/摘要后重试",
    );
  }
  const sha256 = sha256Hex(bytes);
  const sourceType = normalizeDocumentSourceType(input.sourceType);
  const sourceMeta = sanitizeSourceMeta(input.sourceMeta);
  const existing = await ctx.index.getDocument(input.docId);
  if (
    existing &&
    existing.sourcePath !== input.sourcePath &&
    existing.sourcePath !== `snapshot:${input.docId}`
  ) {
    throw new DomainError(
      "AW_STORE_CORRUPT",
      "合成导入 docId 与已有文档路径冲突",
      "更换 docId 或检查证据索引",
    );
  }
  const existingKbId = existing?.kbId ?? DEFAULT_KB_ID;
  const kbChanged = existing !== undefined && existingKbId !== kbId;
  // 键序无关比较；capturedAt 是抓取时刻而非语义内容，仅时间戳变化时保持 unchanged 并沿用旧元数据。
  const semanticMeta = (meta: DocumentSourceMeta | undefined): string => {
    const clean = sanitizeSourceMeta(meta);
    const { capturedAt: _capturedAt, ...rest } = clean;
    return canonicalJson(rest);
  };
  const metaChanged =
    existing !== undefined &&
    (normalizeDocumentSourceType(existing.sourceType) !== sourceType ||
      semanticMeta(existing.sourceMeta) !== semanticMeta(sourceMeta));
  if (existing && existing.sha256 === sha256 && !kbChanged && !metaChanged) {
    const keptMeta = existing.sourceMeta ?? sourceMeta;
    const res: ImportResult = {
      docId: input.docId,
      sourceName: existing.sourceName,
      chunks: existing.chunkCount,
      indexed: true,
      sha256,
      outcome: "unchanged",
      degraded: false,
      kbId,
      sourceType,
      sourceMeta: keptMeta,
    };
    ctx.emit?.({
      type: "ingest",
      docId: input.docId,
      chunks: existing.chunkCount,
      outcome: "unchanged",
      reason: "same_sha",
      contentHash: sha256.slice(0, 16),
      kbId,
    });
    return { kind: "unchanged", result: res };
  }
  if (existing && input.replace === false && (existing.sha256 !== sha256 || metaChanged)) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      "合成导入内容或元数据已变化且 replace=false",
      "启用 replace 或先删除旧文档",
    );
  }
  return {
    kind: "ready",
    format: "md",
    realPath: input.sourcePath,
    sourceName: input.sourceName.slice(0, 200),
    bytes,
    sha256,
    docId: input.docId,
    byteSize: bytes.byteLength,
    existing: Boolean(existing),
    replace: input.replace !== false,
    kbId,
    sourceType,
    sourceMeta,
    preprocessedText: text,
  };
}
