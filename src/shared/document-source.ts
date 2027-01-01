/**
 * 证据来源类型与受控来源元数据（纯共享层，数学模型 §12.2）。
 * 边界：仅白名单字段与长度限制；不含正文/本地绝对路径/凭据；未知字段丢弃。
 */
import type { DocumentSourceMeta, DocumentSourceType, PackDocType } from "../contracts/ports";
export type { DocumentSourceMeta, DocumentSourceType, PackDocType } from "../contracts/ports";

/** 知识包条目知识类型白名单（与 pack-manifest 校验共用）。 */
export const PACK_DOC_TYPES: readonly PackDocType[] = ["skill", "concept", "reference"];
export const PACK_DOC_TYPE_LABELS: Readonly<Record<PackDocType, string>> = {
  skill: "技能",
  concept: "概念",
  reference: "参考",
};

export function isPackDocType(value: unknown): value is PackDocType {
  return typeof value === "string" && (PACK_DOC_TYPES as readonly string[]).includes(value);
}

export const DOCUMENT_SOURCE_TYPES: readonly DocumentSourceType[] = [
  "file",
  "web",
  "workspace_scan",
  "session_review",
  "offline",
  "pack",
];

/** 来源类型的简短中文标签（UI 徽标/筛选项统一文案，不暴露路径或元数据）。 */
export const DOCUMENT_SOURCE_LABELS: Readonly<Record<DocumentSourceType, string>> = {
  file: "本地文件",
  web: "网页",
  workspace_scan: "工作区基线",
  session_review: "会话复盘",
  offline: "内置离线",
  pack: "知识包",
};

export function documentSourceTypeLabel(value: DocumentSourceType | undefined): string {
  return DOCUMENT_SOURCE_LABELS[normalizeDocumentSourceType(value)];
}

export function isDocumentSourceType(value: unknown): value is DocumentSourceType {
  return typeof value === "string" && (DOCUMENT_SOURCE_TYPES as readonly string[]).includes(value);
}

export function normalizeDocumentSourceType(value: unknown): DocumentSourceType {
  return isDocumentSourceType(value) ? value : "file";
}

const STRING_LIMITS: Record<string, number> = {
  sourceUrl: 2048,
  requestedUrl: 2048,
  siteDomain: 253,
  pageTitle: 200,
  fetchedAt: 40,
  contentType: 120,
  workspaceName: 120,
  workspaceHash: 64,
  capturedAt: 40,
  extractTool: 40,
  packId: 64,
  packVersion: 40,
  packEntryHash: 64,
};

// eslint-disable-next-line no-control-regex -- 有意匹配需要拒绝的控制字符
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function cleanString(raw: unknown, maxLen: number): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > maxLen || CONTROL_RE.test(trimmed)) return undefined;
  return trimmed;
}

export function sanitizeSourceMeta(raw: unknown): DocumentSourceMeta {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const src = raw as Record<string, unknown>;
  const out: DocumentSourceMeta = {};
  for (const [key, limit] of Object.entries(STRING_LIMITS)) {
    const clean = cleanString(src[key], limit);
    if (clean !== undefined) out[key as keyof DocumentSourceMeta] = clean as never;
  }
  if (
    typeof src.statusCode === "number" &&
    Number.isInteger(src.statusCode) &&
    src.statusCode >= 0 &&
    src.statusCode <= 999
  ) {
    out.statusCode = src.statusCode;
  }
  if (typeof src.truncated === "boolean") out.truncated = src.truncated;
  if (isPackDocType(src.packDocType)) out.packDocType = src.packDocType;
  if (Array.isArray(src.scannedFiles)) {
    const files: string[] = [];
    for (const item of src.scannedFiles) {
      const clean = cleanString(item, 200);
      if (clean && !files.includes(clean)) files.push(clean);
      if (files.length >= 50) break;
    }
    if (files.length > 0) out.scannedFiles = files;
  }
  return out;
}

/** 面向模型/UI 的单行来源标签（不暴露本机绝对路径）。 */
export function describeDocumentSource(
  sourceType: DocumentSourceType | undefined,
  meta: DocumentSourceMeta | undefined,
): string {
  const type = normalizeDocumentSourceType(sourceType);
  if (type === "web") {
    const domain = meta?.siteDomain || "web";
    const title = meta?.pageTitle ? `《${meta.pageTitle}》` : "";
    const fetched = meta?.fetchedAt ? `，抓取于 ${meta.fetchedAt}` : "";
    return `网页 ${domain}${title}${fetched}`;
  }
  if (type === "workspace_scan") {
    const name = meta?.workspaceName || "workspace";
    return `工作区基线 ${name}${meta?.workspaceHash ? `（${meta.workspaceHash.slice(0, 12)}）` : ""}`;
  }
  if (type === "session_review") return "会话复盘候选";
  if (type === "offline") {
    const domain = meta?.siteDomain || "官方资料";
    const title = meta?.pageTitle ? `《${meta.pageTitle}》` : "";
    const captured = meta?.capturedAt || meta?.fetchedAt;
    return `内置离线 · ${domain}${title}${captured ? ` · 整理于 ${captured.slice(0, 10)}` : ""}`;
  }
  if (type === "pack") {
    const pack = meta?.packId || "知识包";
    const version = meta?.packVersion ? ` v${meta.packVersion}` : "";
    const kind =
      meta?.packDocType && isPackDocType(meta.packDocType)
        ? ` · ${PACK_DOC_TYPE_LABELS[meta.packDocType]}`
        : "";
    const title = meta?.pageTitle ? `《${meta.pageTitle}》` : "";
    return `知识包 ${pack}${version}${kind}${title}`;
  }
  return "本地文件";
}
