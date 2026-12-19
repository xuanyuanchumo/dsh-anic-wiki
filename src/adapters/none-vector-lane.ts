/**
 * 默认空向量 lane：向量能力关闭时返回空结果并携带 reason，供状态与降级解释。
 * 边界：不访问网络、不持有模型/密钥；不影响词法路径。
 * 质量属性：FR-02、EXT-03、REL-05。
 */
import type { VectorLane } from "../contracts/ports";

export class NoneVectorLane implements VectorLane {
  readonly kind = "none" as const;

  constructor(readonly reason = "disabled") {}

  async search(
    _query: string,
    _topK: number,
  ): Promise<Array<{ docId: string; chunkId: number; score: number }>> {
    return [];
  }
}

export function createNoneVectorLane(reason?: string): NoneVectorLane {
  return new NoneVectorLane(reason);
}
