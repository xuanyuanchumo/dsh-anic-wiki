/**
 * 隐私脱敏（幂等映射 R(R(x))=R(x)）。
 * 职责：移除邮箱、手机号、密钥、用户目录路径；对象递归脱敏。
 * 边界：只做模式匹配，不调用网络/文件；不替代审批与权限控制。
 * 失败模式：非字符串按原样返回；循环对象由调用方避免。
 * 质量属性：SEC-03、OBS-03、OBS-05。
 */
import { sha256Hex } from "./hash";

const RULES: Array<[RegExp, string]> = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
  [/(?:\+?86[-\s]?)?1[3-9]\d{9}\b/g, "[phone]"],
  [/\b(?:sk|pk|ghp|gho|xoxb|xoxp)-[A-Za-z0-9_-]{8,}\b/g, "[secret]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [secret]"],
  [/[A-Za-z]:\\Users\\[^\\\s"'<>]+/g, "[path]"],
  [/\/(?:home|Users)\/[^/\s"'<>]+/g, "[path]"],
];

export function redact(text: string): string {
  let out = text;
  for (const [pattern, replacement] of RULES) out = out.replace(pattern, replacement);
  return out;
}

export function redactObject<T>(value: T): T {
  if (typeof value === "string") return redact(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => redactObject(v)) as unknown as T;
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = redactObject(v);
    return out as T;
  }
  return value;
}

/** 构造不含原文的反馈 note 哈希（sha256 前 16 位）。 */
export function noteHash(note: string): string {
  return sha256Hex(note).slice(0, 16);
}
