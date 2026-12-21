/**
 * 工具参数兜底校验与异常→信封转换。
 * 职责：宿主不保证参数校验，所有工具入口再校一次；DomainError 映射为结构化失败信封。
 * 边界：不读环境；不泄漏堆栈；错误文案可操作。
 * 失败模式：非法输入抛 DomainError(AW_BAD_REQUEST)。
 * 质量属性：REL-05、SEC-03、MNT-02。
 */
import { DomainError, asDomainError, failEnvelope, type ToolEnvelope } from "../contracts/errors";

export function asObject(raw: unknown): Record<string, unknown> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new DomainError("AW_BAD_REQUEST", "参数必须为对象", "按工具 schema 传入 JSON 对象");
  }
  return raw as Record<string, unknown>;
}

export function reqStr(obj: Record<string, unknown>, key: string, min = 1, max = 500): string {
  const v = obj[key];
  if (typeof v !== "string")
    throw new DomainError("AW_BAD_REQUEST", `${key} 必须为字符串`, `提供非空字符串 ${key}`);
  const s = v.trim();
  if (s.length < min)
    throw new DomainError("AW_BAD_REQUEST", `${key} 不能为空`, `提供非空字符串 ${key}`);
  if (s.length > max)
    throw new DomainError(
      "AW_BAD_REQUEST",
      `${key} 超过最大长度 ${max}`,
      `缩短 ${key} 到 ${max} 字符以内`,
    );
  return s;
}

export function optStr(obj: Record<string, unknown>, key: string, max = 500): string | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string")
    throw new DomainError("AW_BAD_REQUEST", `${key} 必须为字符串`, `提供字符串 ${key}`);
  const s = v.trim();
  if (s.length === 0) return undefined;
  if (s.length > max)
    throw new DomainError(
      "AW_BAD_REQUEST",
      `${key} 超过最大长度 ${max}`,
      `缩短 ${key} 到 ${max} 字符以内`,
    );
  return s;
}

export function optInt(
  obj: Record<string, unknown>,
  key: string,
  min: number,
  max: number,
  fallback?: number,
): number | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "number" || !Number.isFinite(v) || Math.floor(v) !== v || v < min || v > max) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      `${key} 必须为 ${min}..${max} 的整数`,
      `修正 ${key} 取值`,
    );
  }
  return v;
}

export function optBool(obj: Record<string, unknown>, key: string, fallback: boolean): boolean {
  const v = obj[key];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== "boolean")
    throw new DomainError("AW_BAD_REQUEST", `${key} 必须为布尔值`, `传入 true 或 false`);
  return v;
}

export function toErrorEnvelope(err: unknown): ToolEnvelope {
  if (err instanceof DomainError) {
    return failEnvelope(err.code, err.message, err.fix, undefined, err.code === "AW_DEGRADED");
  }
  const d = asDomainError(err);
  const text = d.message.length > 240 ? `${d.message.slice(0, 240)}…` : d.message;
  return failEnvelope(d.code, text, d.fix, undefined, d.code === "AW_DEGRADED");
}

export async function guarded(fn: () => Promise<ToolEnvelope>): Promise<ToolEnvelope> {
  try {
    return await fn();
  } catch (err) {
    return toErrorEnvelope(err);
  }
}
