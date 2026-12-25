/**
 * Web 路由错误码归一单测：DomainError 大写错误码 → 稳定小写路由码与 HTTP 状态。
 */
import { describe, expect, it } from "vite-plus/test";
import { DomainError } from "../../src/contracts/errors";
import { errorCode, mapErrorStatus } from "../../src/host/web-errors";

describe("web route error mapping", () => {
  it("maps DomainError codes to stable lowercase route codes and statuses", () => {
    const bad = new DomainError("AW_BAD_REQUEST", "参数无效", "检查输入");
    expect(errorCode(bad)).toBe("bad_request");
    expect(mapErrorStatus(bad)).toBe(400);

    const missing = new DomainError("AW_NOT_FOUND", "不存在", "刷新后重试");
    expect(errorCode(missing)).toBe("not_found");
    expect(mapErrorStatus(missing)).toBe(404);

    const denied = new DomainError("AW_PATH_DENIED", "越权路径", "选择授权目录");
    expect(errorCode(denied)).toBe("forbidden");
    expect(mapErrorStatus(denied)).toBe(403);

    const unknown = new DomainError("AW_STORE_CORRUPT", "存储损坏", "重建索引");
    expect(errorCode(unknown)).toBe("unavailable");
    expect(mapErrorStatus(unknown)).toBe(503);
  });

  it("keeps lowercase route codes and explicit HTTP status overrides", () => {
    expect(errorCode({ code: "invalid_body" })).toBe("invalid_body");
    expect(mapErrorStatus({ code: "invalid_body" })).toBe(400);
    expect(mapErrorStatus({ code: "settings_conflict" })).toBe(409);
    expect(mapErrorStatus({ code: "custom_error", status: 429 })).toBe(429);
    expect(mapErrorStatus({ code: "custom_error", status: 99 })).toBe(503);
    expect(mapErrorStatus(new Error("boom"))).toBe(503);
  });
});
