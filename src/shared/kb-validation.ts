/**
 * 自定义知识库的严格写入校验（Host 受控配置与 Client 设置表单共用，L0 纯函数）。
 * 与 knowledge-bases.ts 的容错归一化不同：写入路径不做静默修正，越界/非法字符直接返回稳定 reason。
 * 质量属性：FR-29、FR-31、SEC-03、MNT-01。
 */
import {
  BUILTIN_KNOWLEDGE_BASES,
  KB_ID_PATTERN,
  MAX_CUSTOM_KNOWLEDGE_BASES,
  MAX_KB_DESCRIPTION_CHARS,
  MAX_KB_LABEL_CHARS,
  type KnowledgeBaseCaptureMode,
  type KnowledgeBaseCustomConfig,
} from "./knowledge-bases";
import { isObj } from "./guards-core";

export type CustomKbParseResult<T> = { ok: true; value: T } | { ok: false; reason: string };

function hasControlChars(text: string): boolean {
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/** 严格校验单条自定义知识库写入：拒绝未知键、超长截断、控制字符与内置占用。 */
export function validateCustomKnowledgeBaseEntry(
  raw: unknown,
): CustomKbParseResult<KnowledgeBaseCustomConfig> {
  if (!isObj(raw)) return { ok: false, reason: "not_object" };
  if (
    !Object.keys(raw).every(
      (key) => key === "id" || key === "label" || key === "description" || key === "captureMode",
    )
  ) {
    return { ok: false, reason: "unknown_field" };
  }
  if (typeof raw.id !== "string") return { ok: false, reason: "invalid_id" };
  const id = raw.id;
  if (id !== id.trim() || id !== id.toLowerCase() || !KB_ID_PATTERN.test(id)) {
    return { ok: false, reason: "invalid_id" };
  }
  if (BUILTIN_KNOWLEDGE_BASES.some((kb) => kb.id === id)) {
    return { ok: false, reason: "builtin_id" };
  }
  if (typeof raw.label !== "string") return { ok: false, reason: "invalid_label" };
  const label = raw.label.trim();
  const labelLen = Array.from(label).length;
  if (labelLen < 1 || labelLen > MAX_KB_LABEL_CHARS || hasControlChars(label)) {
    return { ok: false, reason: "invalid_label" };
  }
  let description = "";
  if (raw.description !== undefined) {
    if (typeof raw.description !== "string") return { ok: false, reason: "invalid_description" };
    description = raw.description.trim();
    if (Array.from(description).length > MAX_KB_DESCRIPTION_CHARS || hasControlChars(description)) {
      return { ok: false, reason: "invalid_description" };
    }
  }
  let captureMode: KnowledgeBaseCaptureMode = "proposal";
  if (raw.captureMode !== undefined) {
    if (raw.captureMode !== "off" && raw.captureMode !== "proposal") {
      return { ok: false, reason: "invalid_capture_mode" };
    }
    captureMode = raw.captureMode;
  }
  return { ok: true, value: { id, label, description, captureMode } };
}

/** 严格校验完整自定义知识库列表：数量上限、重复 id 与逐条字段一并校验。 */
export function validateCustomKnowledgeBaseList(
  raw: unknown,
): CustomKbParseResult<KnowledgeBaseCustomConfig[]> {
  if (!Array.isArray(raw)) return { ok: false, reason: "not_array" };
  if (raw.length > MAX_CUSTOM_KNOWLEDGE_BASES) return { ok: false, reason: "too_many" };
  const items: KnowledgeBaseCustomConfig[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const parsed = validateCustomKnowledgeBaseEntry(entry);
    if (!parsed.ok) return parsed;
    if (seen.has(parsed.value.id)) return { ok: false, reason: "duplicate_id" };
    seen.add(parsed.value.id);
    items.push(parsed.value);
  }
  return { ok: true, value: items };
}
