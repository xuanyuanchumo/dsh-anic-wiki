/**
 * 内置离线知识种子类型（原创中文学习摘要，注明官方来源与整理日期）。
 * 边界：纯类型；不访问网络/文件系统；不包含许可证受限的整篇原文。
 */
export type OfflineSeedCategory = "java" | "dsh";

export interface OfflineKnowledgeSeed {
  /** 稳定短 ID（仅字母数字与连字符），用于派生确定性 docId 与 sourcePath。 */
  id: string;
  category: OfflineSeedCategory;
  title: string;
  /** 官方来源页面 URL（可追溯，不含跟踪参数）。 */
  sourceUrl: string;
  siteDomain: string;
  /** 整理日期（ISO 日期），用于来源元数据展示。 */
  capturedAt: string;
  /** Markdown 学习摘要正文（原创编写，基于官方文档事实）。 */
  text: string;
}
