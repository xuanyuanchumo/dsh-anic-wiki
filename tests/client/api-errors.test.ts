/**
 * 客户端 HTTP 错误归一补充单测：损坏提案错误映射为稳定 AW_STORE_CORRUPT。
 */
import { describe, expect, it } from "vite-plus/test";
import { mapHttpError } from "../../src/client/api-errors";

describe("client api error mapping", () => {
  it("maps proposal_corrupt to AW_STORE_CORRUPT with user-facing guidance", () => {
    const err = mapHttpError(400, "proposal_corrupt");
    expect(err.code).toBe("AW_STORE_CORRUPT");
    expect(err.message).toContain("提案记录损坏");
    expect(err.fix).toContain("重新生成");
  });
});
