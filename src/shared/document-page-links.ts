/**
 * 页面来源引用与证据文档的归属匹配规则（v0.15.0，FR-86）。
 * 职责：统一识别页面 frontmatter.sources 中的 `docId#chunk@hash` 锚点与旧式相对来源路径，
 * 使文档详情可反查“引用此文档的页面”，与编译输出的来源格式及 fixture 历史格式兼容。
 * 边界：纯函数、仅字符串规整；不读取文件、不暴露 sourcePath 给客户端。
 * 失败模式：未知/非字符串来源返回 false，绝不因畸形来源抛错。
 * 质量属性：FR-86、SEC-03、MNT-01。
 */
import { WIKI_LINK_PAGE_ID_RE } from "./wiki-links";

const DOC_ID_RE = /^[a-f0-9]{16}$/;

function normalizeRefPath(raw: string): string {
  const normalized = raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/\/{2,}/g, "/")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .toLowerCase();
  return normalized.length > 1 ? normalized.replace(/\/+$/, "") : normalized;
}

function pathRefersToCandidate(source: string, candidate: string): boolean {
  if (!source || !candidate) return false;
  if (source === candidate) return true;
  if (!source.includes("/")) return false;
  // 历史页面常记录仓库相对路径（samples/x.md），而索引保存绝对 sourcePath（/repo/samples/x.md）或仅 basename。
  if (candidate.endsWith(`/${source}`)) return true;
  return candidate === source.slice(source.lastIndexOf("/") + 1);
}

/** 页面来源条目是否指向指定文档；sourcePath/sourceName 仅参与服务端内部比较。 */
export function sourceRefersToDocument(
  source: unknown,
  docId: string,
  sourcePath?: string,
  sourceName?: string,
): boolean {
  if (typeof source !== "string") return false;
  const raw = source.trim();
  if (!raw) return false;
  const id = docId.trim().toLowerCase();
  if (DOC_ID_RE.test(id)) {
    const lower = raw.toLowerCase();
    if (lower === id || lower.startsWith(`${id}#`) || lower.startsWith(`${id}@`)) return true;
  }
  const normalizedSource = normalizeRefPath(raw);
  if (!normalizedSource) return false;
  if (sourcePath && pathRefersToCandidate(normalizedSource, normalizeRefPath(sourcePath))) {
    return true;
  }
  if (sourceName && pathRefersToCandidate(normalizedSource, normalizeRefPath(sourceName))) {
    return true;
  }
  return false;
}

/** 页面 sources 列表中任一条目指向该文档即视为引用（容忍旧对象格式但只读取 docId 字段）。 */
export function pageReferencesDocument(
  sources: unknown,
  docId: string,
  sourcePath?: string,
  sourceName?: string,
): boolean {
  if (!Array.isArray(sources)) return false;
  for (const entry of sources) {
    if (typeof entry === "string") {
      if (sourceRefersToDocument(entry, docId, sourcePath, sourceName)) return true;
      continue;
    }
    if (entry !== null && typeof entry === "object") {
      const legacyId = (entry as Record<string, unknown>).docId;
      if (
        typeof legacyId === "string" &&
        legacyId.trim().toLowerCase() === docId.trim().toLowerCase()
      ) {
        return true;
      }
    }
  }
  return false;
}

/** 过滤可安全渲染为内链的 pageId。 */
export function isValidWikiPageId(raw: string): boolean {
  return WIKI_LINK_PAGE_ID_RE.test(raw);
}
