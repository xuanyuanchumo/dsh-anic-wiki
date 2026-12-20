/** 状态视图使用的最小端口接口，避免 host/status 与具体适配器实现耦合。 */
export type { LexicalIndex } from "../contracts/ports";

export interface WikiStoreLike {
  readonly kind: string;
  listPages(): Promise<unknown[]>;
  /** 可选：按 pageId 读取单页；缺失时 ConsoleService 回退 listPages 查找。 */
  getPage?(pageId: string): Promise<unknown>;
}

export interface ProposalStoreLike {
  pendingCount(): Promise<number>;
}
