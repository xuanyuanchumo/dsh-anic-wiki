/**
 * 配置契约类型（纯层，无宿主依赖）：供 config schema 与 config-normalize 共享。
 * 质量属性：MNT-01、COMPAT-02、SEC-02。
 */
export interface AnicWikiConfig {
  evidence: { maxSourceBytes: number; vector: { enabled: boolean } };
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
