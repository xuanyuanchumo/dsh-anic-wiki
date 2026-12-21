/**
 * ConsoleService 统一错误类型（独立模块避免 service 与 KB 用例循环依赖）。
 * 边界：仅携带 HTTP status 与稳定 code；reason 仅供日志/测试，不直接回显给客户端。
 */
export class ConsoleError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly reason?: string,
  ) {
    super(reason ?? code);
    this.name = "ConsoleError";
  }
}
