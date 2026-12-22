/**
 * 运维 Web 操作错误：携带稳定 error code 与 HTTP 状态，供 Web 路由统一映射（不暴露堆栈/路径）。
 * 边界：仅用于 web-routes-ops / storage-runtime 的知识包与编译预览操作。
 */
export class UiOpError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly fix: string,
    public readonly status: number,
  ) {
    super(message);
    this.name = "UiOpError";
  }
}
