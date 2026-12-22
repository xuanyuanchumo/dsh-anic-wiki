/**
 * 设置 patch 的 knowledgeBases 子对象校验（自定义库整表替换 + 引用一致性）。
 * 边界：纯函数；不读写配置、不调用宿主；由 validateSettingsPatch 在整体白名单通过后调用。
 * 质量属性：FR-29、FR-31、SEC-03、MNT-01。
 */
import type { SettingsPatchDto } from "./dto";
import type { AnicWikiStorageConfig } from "./storage-config";
import { isObj } from "./guards-core";
import { validateCustomKnowledgeBaseList } from "./kb-validation";
import {
  MAX_CUSTOM_KNOWLEDGE_BASES,
  buildKnowledgeBaseDescriptors,
  normalizeKnowledgeBaseId,
  type KnowledgeBaseDescriptor,
} from "./knowledge-bases";

export interface SettingsPatchContext {
  /** 当前注册表（内置 + 已配置自定义）。 */
  descriptors: readonly KnowledgeBaseDescriptor[];
  /** 当前生效默认写入知识库；移除其引用条目时必须同时改写。 */
  defaultWrite?: string;
  /** 当前生效逐轮召回范围；空数组表示全部知识库。 */
  recallScope?: readonly string[];
  /** 当前生效存储配置；用于校验 storage 子 patch 的跨字段约束。 */
  storage?: AnicWikiStorageConfig;
}

export type KnowledgeBasesSubPatch = NonNullable<SettingsPatchDto["knowledgeBases"]>;

export type KnowledgeBasesPatchResult =
  | { ok: true; value: KnowledgeBasesSubPatch; fields: number }
  | { ok: false; reason: string };

function ownKeysWithin(obj: Record<string, unknown>, allowed: readonly string[]): boolean {
  const set = new Set(allowed);
  return Object.keys(obj).every((key) => set.has(key));
}

/**
 * 校验 knowledgeBases 子 patch：custom 提供时整表替换并重建注册表，
 * 在同一 patch 内校验 defaultWrite/recallScope 对新注册表的引用；
 * 移除仍被引用且未同步改写的自定义库返回 kb_in_use。
 */
export function validateKnowledgeBasesPatch(
  raw: unknown,
  context: SettingsPatchContext,
): KnowledgeBasesPatchResult {
  if (!isObj(raw) || !ownKeysWithin(raw, ["defaultWrite", "recallScope", "custom"])) {
    return { ok: false, reason: "invalid_knowledge_bases" };
  }
  const out: KnowledgeBasesSubPatch = {};
  let effectiveDescriptors = context.descriptors;
  let customProvided = false;
  let fields = 0;

  if (raw.custom !== undefined) {
    const parsedCustom = validateCustomKnowledgeBaseList(raw.custom);
    if (!parsedCustom.ok) return { ok: false, reason: "invalid_custom_kb" };
    out.custom = parsedCustom.value;
    effectiveDescriptors = buildKnowledgeBaseDescriptors(parsedCustom.value);
    customProvided = true;
    fields += 1;
  }
  const known = new Set(effectiveDescriptors.map((item) => item.id));
  if (raw.defaultWrite !== undefined) {
    const id = normalizeKnowledgeBaseId(raw.defaultWrite);
    if (!id || !known.has(id)) return { ok: false, reason: "unknown_kb" };
    out.defaultWrite = id;
    fields += 1;
  } else if (customProvided) {
    const currentDefault = normalizeKnowledgeBaseId(context.defaultWrite);
    if (currentDefault && !known.has(currentDefault)) {
      return { ok: false, reason: "kb_in_use" };
    }
  }
  if (raw.recallScope !== undefined) {
    if (
      !Array.isArray(raw.recallScope) ||
      raw.recallScope.length > MAX_CUSTOM_KNOWLEDGE_BASES + 3
    ) {
      return { ok: false, reason: "invalid_recall_scope" };
    }
    const scope: string[] = [];
    for (const item of raw.recallScope) {
      const id = normalizeKnowledgeBaseId(item);
      if (!id || !known.has(id)) return { ok: false, reason: "unknown_kb" };
      if (!scope.includes(id)) scope.push(id);
    }
    out.recallScope = scope;
    fields += 1;
  } else if (customProvided) {
    const referencedRemoved = (context.recallScope ?? []).some((item) => {
      const id = normalizeKnowledgeBaseId(item);
      return id !== undefined && !known.has(id);
    });
    if (referencedRemoved) return { ok: false, reason: "kb_in_use" };
  }
  return { ok: true, value: out, fields };
}
