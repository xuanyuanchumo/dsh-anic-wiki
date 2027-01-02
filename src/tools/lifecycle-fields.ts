/**
 * awiki_lifecycle(update) 元数据修复字段校验与 patch 写入（FR-91，v0.18.0）。
 * 职责：解析 sources（整组替换/清空）、appliesTo（规范化/清空）、validFrom/validUntil（ISO 规范化/顺序校验）、
 *       supersededBy（同库存在性/归档/取代环校验/解除）与 refreshUpdated（确认时效），就地写入 patch。
 * 边界：纯参数校验与补丁构造；不写存储、不提交提案、不发起审批；不做内容清洗（由 lifecycle 主流程负责）。
 * 失败模式：任何非法参数抛 AW_BAD_REQUEST（错误消息不回显超长原文），由主流程统一转错误信封。
 * 质量属性：FR-91、SEC-04、REL-06、MNT-01。
 */
import { DomainError } from "../contracts/errors";
import type { PagePatch, PageRecord } from "../contracts/ports";
import { isValidTrace } from "../engines/quality";
import { normalizeIsoTimestamp, validateAppliesTo } from "../shared/applicability";
import { pageKnowledgeBaseId } from "../shared/knowledge-bases";

const PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;
export const LIFECYCLE_SOURCE_MAX_ITEMS = 20;
export const LIFECYCLE_SOURCE_MAX_CHARS = 160;
export const LIFECYCLE_TIMESTAMP_MAX_CHARS = 40;

export interface LifecycleMetadataResult {
  changed: boolean;
  /** 本次显式提供的字段名（按固定顺序），供响应 updatedFields 与测试断言。 */
  fields: string[];
}

function bad(message: string, hint: string): DomainError {
  return new DomainError("AW_BAD_REQUEST", message, hint);
}

/** 校验并规范化来源清单：0–20 条、去首尾空白、去重保序，每条必须是可追溯引用（证据/会话/页面）。 */
export function normalizeLifecycleSources(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    throw bad(
      "sources 必须为字符串数组",
      "传入可追溯引用数组（docId#chunkId[@hash16]、session:<16位哈希> 或 [[pageId]]），传 [] 清空来源",
    );
  }
  if (raw.length > LIFECYCLE_SOURCE_MAX_ITEMS) {
    throw bad(
      `sources 最多 ${LIFECYCLE_SOURCE_MAX_ITEMS} 条`,
      "精简来源清单后重试（仅保留关键可追溯引用）",
    );
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") {
      throw bad(
        "sources 必须为字符串数组",
        '传入字符串引用数组，如 ["aaaaaaaaaaaaaaaa#0","[[peer-page]]"]',
      );
    }
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > LIFECYCLE_SOURCE_MAX_CHARS || !isValidTrace(trimmed)) {
      throw bad(
        `sources 含非法或过长引用：${trimmed.slice(0, 48) || "（空）"}`,
        "仅支持 docId#chunkId[@hash16]、session:<16位哈希> 或 [[pageId]]，每条 ≤160 字符",
      );
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

function parseTimestampField(raw: unknown, key: "validFrom" | "validUntil"): string {
  if (typeof raw !== "string") {
    throw bad(
      `${key} 必须为 ISO 日期/时间字符串`,
      "例：2027-12-31 或 2027-12-31T00:00:00Z；传空字符串清除",
    );
  }
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.length > LIFECYCLE_TIMESTAMP_MAX_CHARS) {
    throw bad(`${key} 过长`, "使用 ISO 日期（YYYY-MM-DD）或时间戳（≤40 字符），传空字符串清除");
  }
  const normalized = normalizeIsoTimestamp(trimmed);
  if (!normalized) {
    throw bad(
      `${key} 非合法 ISO 日期/时间：${trimmed.slice(0, 40)}`,
      "例：2027-12-31 或 2027-12-31T00:00:00Z；传空字符串清除",
    );
  }
  return normalized;
}

/** 校验 supersededBy：同库存在、未归档的其它页面；沿取代链检测环；空字符串表示解除取代。 */
export async function resolveLifecycleSupersedeTarget(
  raw: unknown,
  existing: PageRecord,
  kbId: string,
  loadPages: () => Promise<PageRecord[]>,
): Promise<string> {
  if (typeof raw !== "string") {
    throw bad("supersededBy 必须为字符串", "传同库替代页面 ID，或传空字符串解除取代关系");
  }
  const targetId = raw.trim();
  if (!targetId) return "";
  if (!PAGE_ID_RE.test(targetId)) {
    throw bad(
      `supersededBy 非法：${targetId.slice(0, 64)}`,
      "传 kebab-case 页面 ID，或传空字符串解除取代关系",
    );
  }
  if (targetId === existing.pageId) {
    throw bad("supersededBy 不能指向自身", "选择同库内的其它替代页面");
  }
  const pages = await loadPages();
  const byId = new Map(pages.map((page) => [page.pageId, page]));
  const target = byId.get(targetId);
  if (!target) {
    throw bad(
      `supersededBy 目标页面不存在：${targetId}`,
      "先用 awiki_memory_search 确认同库替代页面 ID",
    );
  }
  if (pageKnowledgeBaseId(target) !== kbId) {
    throw bad(`supersededBy 只能指向同库页面（${kbId}）`, "选择当前知识库内的替代页面");
  }
  if (target.archived === true) {
    throw bad(
      `supersededBy 不能指向已归档页面：${targetId}`,
      "选择未归档的替代页面，或先恢复目标页",
    );
  }
  const visited = new Set<string>([targetId]);
  let cursor: PageRecord | undefined = target;
  while (cursor?.supersededBy) {
    const nextId = cursor.supersededBy;
    if (nextId === existing.pageId) {
      throw bad("supersededBy 会形成取代环", "沿替代链检查，确保不会回到当前页面");
    }
    if (visited.has(nextId)) break;
    visited.add(nextId);
    cursor = byId.get(nextId);
  }
  return targetId;
}

export async function applyLifecycleMetadata(
  args: Record<string, unknown>,
  existing: PageRecord,
  patch: PagePatch,
  kbId: string,
  loadPages: () => Promise<PageRecord[]>,
): Promise<LifecycleMetadataResult> {
  const fields: string[] = [];
  if (args.sources !== undefined) {
    patch.sources = normalizeLifecycleSources(args.sources);
    patch.replaceSources = true;
    fields.push("sources");
  }
  if (args.appliesTo !== undefined) {
    const raw = args.appliesTo;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      throw bad(
        "appliesTo 必须为对象（可含 language/versionRange/environment）",
        "传 { language, versionRange, environment } 之一或组合；传 {} 清空适用范围",
      );
    }
    const checked = validateAppliesTo(raw);
    if (!checked.ok) {
      throw bad(
        `appliesTo 非法：${checked.errors[0] ?? "字段不合法"}`,
        "仅支持 language/versionRange/environment（各 ≤64 字符），传 {} 清空适用范围",
      );
    }
    patch.appliesTo = checked.value ?? {};
    fields.push("appliesTo");
  }
  if (args.validFrom !== undefined) {
    patch.validFrom = parseTimestampField(args.validFrom, "validFrom");
    fields.push("validFrom");
  }
  if (args.validUntil !== undefined) {
    patch.validUntil = parseTimestampField(args.validUntil, "validUntil");
    fields.push("validUntil");
  }
  if (args.validFrom !== undefined || args.validUntil !== undefined) {
    const from = patch.validFrom !== undefined ? patch.validFrom : existing.validFrom;
    const until = patch.validUntil !== undefined ? patch.validUntil : existing.validUntil;
    if (from && until) {
      const fromMs = Date.parse(from);
      const untilMs = Date.parse(until);
      if (Number.isFinite(fromMs) && Number.isFinite(untilMs) && fromMs >= untilMs) {
        throw bad("validFrom 必须早于 validUntil", "调整起止时间，或传空字符串清除其中一项");
      }
    }
  }
  if (args.supersededBy !== undefined) {
    patch.supersededBy = await resolveLifecycleSupersedeTarget(
      args.supersededBy,
      existing,
      kbId,
      loadPages,
    );
    fields.push("supersededBy");
  }
  if (args.refreshUpdated !== undefined) {
    if (typeof args.refreshUpdated !== "boolean") {
      throw bad("refreshUpdated 必须为布尔值", "传 true 确认内容仍有效并刷新 updated 更新时间");
    }
    if (args.refreshUpdated) fields.push("refreshUpdated");
  }
  return { changed: fields.length > 0, fields };
}
