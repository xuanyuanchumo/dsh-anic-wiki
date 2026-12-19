/**
 * 工具层知识库参数解析：把不可信模型参数映射到当前配置注册表内的知识库 ID。
 * 职责：校验与拒绝未知知识库；提供默认写入知识库。
 * 边界：只读工具运行期配置；不写配置、不访问存储。
 * 失败模式：非法/未知 ID 抛 AW_BAD_REQUEST（含修复建议）。
 * 质量属性：SEC-02、FR-29、MNT-01。
 */
import { DomainError } from "../contracts/errors";
import type { AnicWikiConfig } from "../contracts/config";
import {
  DEFAULT_KB_ID,
  buildKnowledgeBaseDescriptors,
  isKnownKnowledgeBaseId,
  normalizeKnowledgeBaseId,
} from "../shared/knowledge-bases";

export function resolveToolKbIds(config: AnicWikiConfig): string[] {
  return buildKnowledgeBaseDescriptors(config.knowledgeBases.custom).map((kb) => kb.id);
}

/** 解析显式 kb 参数：未提供返回 undefined；非法或不在注册表抛 AW_BAD_REQUEST。 */
export function optToolKb(config: AnicWikiConfig, raw: string | undefined): string | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const id = normalizeKnowledgeBaseId(raw);
  const known = resolveToolKbIds(config);
  if (!id || !known.includes(id)) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      `未知知识库：${raw.slice(0, 40)}`,
      `使用 ${known.slice(0, 8).join("/")} 之一`,
    );
  }
  return id;
}

/** 默认写入知识库：配置值需在当前注册表内，否则回退 general。 */
export function defaultWriteKb(config: AnicWikiConfig): string {
  const id = normalizeKnowledgeBaseId(config.knowledgeBases.defaultWrite);
  if (!id) return DEFAULT_KB_ID;
  return isKnownKnowledgeBaseId(buildKnowledgeBaseDescriptors(config.knowledgeBases.custom), id)
    ? id
    : DEFAULT_KB_ID;
}
