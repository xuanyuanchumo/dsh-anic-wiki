/**
 * 统一错误码、工具输出信封与 compactJson。
 * 职责：所有层共享的失败表达；剥离 undefined，保证 JSON 无损。
 * 边界：零依赖；不读墙钟、不访问环境。
 * 失败模式：N/A（纯函数）。
 * 质量属性：MNT-02、REL-05、SEC-03。
 */
export const ERROR_CODES = [
  "AW_BAD_REQUEST",
  "AW_NOT_FOUND",
  "AW_PATH_DENIED",
  "AW_IMPORT_TOO_LARGE",
  "AW_IMPORT_UNSUPPORTED",
  "AW_STORE_UNAVAILABLE",
  "AW_STORE_CORRUPT",
  "AW_WRITE_CONFLICT",
  "AW_WRITE_TOO_LARGE",
  "AW_QUOTA_EXCEEDED",
  "AW_FORBIDDEN",
  "NOT_APPROVED",
  "AW_DEGRADED",
  "AW_INTERNAL",
  "AW_STORAGE_GIT_UNAVAILABLE",
  "AW_STORAGE_REPO_CONFLICT",
  "AW_STORAGE_SCHEMA_TOO_NEW",
  "AW_STORAGE_SYNC_AUTH",
  "AW_STORAGE_SYNC_NETWORK",
  "AW_STORAGE_SYNC_CONFLICT",
  "AW_STORAGE_REMOTE_PUBLIC",
  "AW_STORAGE_QUOTA",
  "AW_PACK_INVALID",
  "AW_PACK_SOURCE_DENIED",
  "AW_VECTOR_CACHE_CORRUPT",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ToolEnvelope<T = unknown> {
  ok: boolean;
  text: string;
  data?: T;
  code: ErrorCode | null;
  fix: string | null;
  degraded: boolean;
}

/** 递归移除对象中的 undefined（数组保持顺序）。 */
export function compactJson<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => compactJson(item)) as unknown as T;
  if (
    value !== null &&
    typeof value === "object" &&
    Object.getPrototypeOf(value) === Object.prototype
  ) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item !== undefined) out[key] = compactJson(item);
    }
    return out as T;
  }
  return value;
}

export function okEnvelope<T>(text: string, data: T, degraded = false): ToolEnvelope<T> {
  return { ok: true, text, data, code: null, fix: null, degraded };
}

export function failEnvelope<T = undefined>(
  code: ErrorCode,
  text: string,
  fix: string,
  data?: T,
  degraded = false,
): ToolEnvelope<T> {
  const env: ToolEnvelope<T> = { ok: false, text, code, fix, degraded };
  if (data !== undefined) env.data = data;
  return env;
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === "string" && (ERROR_CODES as readonly string[]).includes(value);
}

/** 领域错误：携带错误码与可执行修复建议，供适配器/引擎抛出并由边界转为信封。 */
export class DomainError extends Error {
  readonly code: ErrorCode;
  readonly fix: string;
  constructor(code: ErrorCode, message: string, fix: string) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.fix = fix;
  }
}

export function asDomainError(err: unknown): DomainError {
  if (err instanceof DomainError) return err;
  const message = err instanceof Error ? err.message : String(err);
  return new DomainError("AW_INTERNAL", message, "查看本地观测日志与 awiki_status");
}
