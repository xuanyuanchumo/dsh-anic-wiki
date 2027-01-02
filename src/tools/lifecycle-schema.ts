/**
 * awiki_lifecycle 工具 JSON Schema 与描述（FR-88 + FR-91，v0.18.0）。
 * 边界：仅声明参数契约；校验与业务逻辑在 lifecycle-fields / lifecycle。
 */
import { objectSchema } from "../contracts/tools";
import { PAGE_TYPES } from "../shared/page-types";

const CONTENT_MAX_CHARS = 64_000;

export const LIFECYCLE_DESCRIPTION =
  "管理知识页面生命周期：action=archive 归档（软删除，可恢复，不参与检索/召回/质量统计）、restore 恢复、update 更新标题/摘要/类型/标签/别名/正文/来源/适用范围/有效期/取代关系或确认时效；全部经提案审批与乐观锁提交。";

export const LIFECYCLE_SCHEMA = objectSchema(
  {
    action: {
      type: "string",
      enum: ["archive", "restore", "update"],
      description:
        "archive 归档（软删除：不参与检索/召回/质量统计，可恢复）；restore 恢复；update 更新元数据或正文",
    },
    pageId: { type: "string", description: "目标页面 pageId（≤64 字符，kebab-case）" },
    title: { type: "string", description: "update 可选：新标题（≤120 字符）" },
    summary: { type: "string", description: "update 可选：新摘要（≤300 字符）" },
    type: { type: "string", enum: [...PAGE_TYPES], description: "update 可选：新页面类型" },
    tags: {
      type: "array",
      items: { type: "string" },
      description: "update 可选：新标签列表（≤20 个，每个 ≤80 字符；空数组表示清空）",
    },
    aliases: {
      type: "array",
      items: { type: "string" },
      description: "update 可选：新别名列表（≤20 个，每个 ≤80 字符；空数组表示清空）",
    },
    content: {
      type: "string",
      description: `update 可选：替换正文内容（≤${CONTENT_MAX_CHARS} 字符；未提供则保留原正文）`,
    },
    sources: {
      type: "array",
      items: { type: "string" },
      description:
        "update 可选：整组替换可追溯来源（≤20 条；仅支持 docId#chunkId[@hash16]、session:<16位哈希>、[[pageId]]，每条 ≤160 字符；空数组清空；未提供保留原来源）",
    },
    appliesTo: {
      type: "object",
      description:
        "update 可选：整组替换适用范围（language/versionRange/environment 至少一项；传 {} 清空；未提供保留原值）",
      properties: {
        language: {
          type: "string",
          description: "适用语言（≤64 字符，规范化小写，如 java/typescript/node/python）",
        },
        versionRange: {
          type: "string",
          description: "SemVer 版本范围（≤64 字符，如 >=18 <21）",
        },
        environment: {
          type: "string",
          description: "适用环境（≤64 字符，如 browser/node/docker）",
        },
      },
    },
    validFrom: {
      type: "string",
      description:
        "update 可选：生效起始时点（ISO 日期/时间，规范化为 UTC ISO；空字符串清除；未提供保留原值）",
    },
    validUntil: {
      type: "string",
      description:
        "update 可选：失效时点（ISO 日期/时间，须晚于 validFrom；空字符串清除；未提供保留原值）",
    },
    supersededBy: {
      type: "string",
      description:
        "update 可选：同库替代页面 pageId（设置后本页视为被取代，不参与检索/质量统计；不能指向自身、跨库、已归档页或形成取代环；空字符串解除；未提供保留原值）",
    },
    refreshUpdated: {
      type: "boolean",
      description:
        "update 可选：true 表示已复核内容仍有效并刷新 updated 时间戳（可单独使用）；false/未提供不产生变更",
    },
  },
  ["action", "pageId"],
);
