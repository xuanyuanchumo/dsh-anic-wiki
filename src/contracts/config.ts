/**
 * 配置契约类型（纯层，无宿主依赖）：供 config schema 与 config-normalize 共享。
 * 质量属性：MNT-01、COMPAT-02、SEC-02。
 */
import type { KnowledgeBaseCustomConfig } from "../shared/knowledge-bases";
import type { AnicWikiStorageConfig } from "../shared/storage-config";

export interface AnicWikiConfig {
  storage: AnicWikiStorageConfig;
  evidence: { maxSourceBytes: number; vector: { enabled: boolean } };
  /**
   * Anic Wiki 自有模型配置：默认 inherit 只读跟随宿主默认模型；
   * custom 时编译增强/审稿/学习辅助仅使用此处选择，绝不写回宿主默认模型。
   */
  model: {
    mode: "inherit" | "custom";
    provider: string;
    model: string;
    reasoningEffort: string;
  };
  knowledgeBases: {
    /** 新建页面/导入文档未显式指定 kb 时的默认写入知识库（必为注册表内 id）。 */
    defaultWrite: string;
    /** 逐轮召回的默认知识库范围；空数组表示全部知识库。 */
    recallScope: string[];
    /** 配置化扩展知识库（最多 16 个；非法条目剔除并降级）。 */
    custom: KnowledgeBaseCustomConfig[];
  };
  compilation: {
    autoCapture: { mode: "off" | "proposal" };
    llm: { enabled: boolean };
  };
  recall: {
    enabled: boolean;
    route: "auto" | "evidence" | "wiki" | "both";
    deadlineMs: number;
    maxTokens: number;
    evidenceMaxTokens: number;
    wikiMaxTokens: number;
    topK: number;
    wikiTopK: number;
    snapshotMaxTokens: number;
  };
  governance: {
    approvalRequired: boolean;
    proposalRetentionDays: number;
    proposalMaxCount: number;
  };
  observability: { enabled: boolean; retentionDays: number };
  audit: { sessionRecords: boolean };
  ui: {
    enabled: boolean;
    routePrefix: string;
    maxSearchResults: number;
    refreshIntervalMs: number;
  };
  compat: { legacyToolNames: boolean };
}
