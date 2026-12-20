/**
 * 客户端稳定标识 SSOT：插件/会话页签/左侧栏入口与 main 槽位 id。
 * 边界：纯常量；无 React/Node/宿主依赖。
 */
export const PLUGIN_ID = "dsh-anic-wiki";
export const PLUGIN_NAME = "anic-wiki";
export const VIEW_ID = "anic-wiki";
export const VIEW_TITLE = "Anic Wiki/知识库";
export const VIEW_ORDER = 60;
/** 左侧栏入口 id 与 main keyed slot 的 key 必须一致。 */
export const PANEL_ID = "dsh-anic-wiki";
export const PANEL_LABEL = "Anic Wiki 知识库";
export const PANEL_ORDER = 70;
/** DSH 官方设置面板与插件页的 Anic Wiki 设置分区 id（settings.section / settings.section.icon 共用）。 */
export const SETTINGS_SECTION_ID = "anic-wiki";
export const SETTINGS_SECTION_LABEL = "Anic Wiki 知识库设置";
export const SETTINGS_SECTION_ORDER = 80;
