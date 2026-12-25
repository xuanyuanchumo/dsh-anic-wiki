/**
 * 只读编译预览表单：本地输入解析、条数/长度/字符集校验与请求体构造（L0 客户端纯函数）。
 * 职责：与 Host validateCompilePreviewRequest 同口径，提前拦截可预判错误；不关注 UI 布局。
 * 边界：不访问 DOM/网络；不调用 LLM；不修改输入对象。
 * 失败模式：返回 { ok:false, error } 中文提示，不抛异常。
 * 质量属性：FR-58、SEC-06、COMPAT-02、MNT-01。
 */
import type { CompilePreviewRequestDto } from "../../shared/ops-dto";

const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
const MAX_ITEMS = 20;
const MAX_ITEM_CHARS = 80;

export interface CompilePreviewFormValues {
  docId: string;
  chunkIds: string;
  summary: string;
  title: string;
  type: string;
  tags: string;
  aliases: string;
  related: string;
}

export type BuildCompilePreviewResult =
  | { ok: true; value: CompilePreviewRequestDto }
  | { ok: false; error: string };

function parseChunkIds(raw: string): { ids?: number[]; error?: string } {
  const tokens = raw
    .split(/[,\s，]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (tokens.length === 0) return {};
  const ids: number[] = [];
  for (const token of tokens) {
    if (!/^\d{1,9}$/.test(token)) return { error: "片段编号必须是非负整数" };
    const n = Number(token);
    if (!ids.includes(n)) ids.push(n);
  }
  if (ids.length > 12) return { error: "最多选择 12 个片段" };
  return { ids };
}

function splitLimited(
  raw: string,
  label: string,
  maxItems: number,
  maxLen: number,
): { items?: string[]; error?: string } {
  const items = raw
    .split(/[,，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (items.length === 0) return {};
  if (items.length > maxItems) return { error: `${label}最多 ${maxItems} 项` };
  if (items.some((item) => Array.from(item).length > maxLen)) {
    return { error: `${label}单项最多 ${maxLen} 字符` };
  }
  return { items };
}

/** 把表单文本转换为 Host 合约请求体；所有超限/非法输入在本地提示，不静默截断。 */
export function buildCompilePreviewInput(
  values: CompilePreviewFormValues,
): BuildCompilePreviewResult {
  const parsed = parseChunkIds(values.chunkIds);
  if (parsed.error) return { ok: false, error: parsed.error };
  const docId = values.docId.trim();
  if (parsed.ids && !docId) return { ok: false, error: "指定片段编号前需先选择来源文档" };
  const summary = values.summary.trim();
  if (!docId && !summary) return { ok: false, error: "请选择来源文档或填写摘要" };
  if (Array.from(summary).length > 4000) {
    return { ok: false, error: "摘要或补充说明最多 4000 字符" };
  }
  const title = values.title.trim();
  if (Array.from(title).length > 80) return { ok: false, error: "页面标题最多 80 字符" };
  const tags = splitLimited(values.tags, "标签", MAX_ITEMS, MAX_ITEM_CHARS);
  if (tags.error) return { ok: false, error: tags.error };
  const aliases = splitLimited(values.aliases, "别名", MAX_ITEMS, MAX_ITEM_CHARS);
  if (aliases.error) return { ok: false, error: aliases.error };
  const related = splitLimited(values.related, "关联页面 ID", 5, 64);
  if (related.error) return { ok: false, error: related.error };
  if (related.items?.some((id) => !PAGE_ID_RE.test(id))) {
    return { ok: false, error: "关联页面 ID 需为 kebab-case（≤64 字符）" };
  }
  const value: CompilePreviewRequestDto = {};
  if (docId) value.docId = docId;
  if (parsed.ids) value.chunkIds = parsed.ids;
  if (summary) value.summary = summary;
  if (title) value.title = title;
  if (values.type) value.type = values.type;
  if (tags.items) value.tags = tags.items;
  if (aliases.items) value.aliases = aliases.items;
  if (related.items) value.relatedPageIds = related.items;
  return { ok: true, value };
}
