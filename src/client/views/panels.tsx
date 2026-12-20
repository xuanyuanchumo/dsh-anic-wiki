/**
 * 四视图聚合出口：保留 `views/panels` 导入路径，具体组件拆分在同目录各视图文件。
 * 边界：仅重导出，不新增逻辑。
 */
export { ErrorBox, type ErrorInfo } from "./ErrorBox";
export { StatusPanel, type StatusPanelProps } from "./StatusPanel";
export { KnowledgeBasePanel, type KnowledgeBasePanelProps } from "./KnowledgeBasePanel";
export { SettingsPanel, type SettingsPanelProps } from "./SettingsPanel";
export { SearchPanel, type SearchPanelProps } from "./SearchPanel";
export { RecallPanel, type RecallPanelProps } from "./RecallPanel";
export { ProposalsPanel, type ProposalsPanelProps } from "./ProposalsPanel";
