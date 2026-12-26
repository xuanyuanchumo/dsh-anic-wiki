/**
 * 隐私脱敏（幂等映射 R(R(x))=R(x)）。
 * 职责：移除邮箱、手机号、密钥、用户目录路径；`redactSecrets` 仅处理凭据类密钥供普通文档导入使用；对象递归脱敏。
 * 边界：只做模式匹配，不调用网络/文件；不替代审批与权限控制。
 * 失败模式：非字符串按原样返回；循环对象由调用方避免。
 * 质量属性：SEC-03、OBS-03、OBS-05。
 */
import { sha256Hex } from "./hash";

const SECRET_RULES: Array<[RegExp, string]> = [
  [/\b(?:sk|pk|ghp|gho|ghu|ghs|ghr|xoxb|xoxp)[-_][A-Za-z0-9_-]{8,}\b/g, "[secret]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[secret]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[secret]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g, "[token]"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, "[private-key]"],
  [/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, "Bearer [secret]"],
  [
    /((?:api[_-]?key|access[_-]?token|auth[_-]?token|token|secret|password|passwd|pwd)\s*[:=]\s*)(["']?)([^\s"'`,;]{6,})\2/gi,
    "$1$2[secret]$2",
  ],
];

const RULES: Array<[RegExp, string]> = [
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "[email]"],
  [/(?:\+?86[-\s]?)?1[3-9]\d{9}\b/g, "[phone]"],
  ...SECRET_RULES,
  [/[A-Za-z]:\\Users\\[^\\\s"'<>]+/g, "[path]"],
  [/\/(?:home|Users)\/[^/\s"'<>]+/g, "[path]"],
];

function applyRules(text: string, rules: Array<[RegExp, string]>): string {
  let out = text;
  for (const [pattern, replacement] of rules) out = out.replace(pattern, replacement);
  return out;
}

export function redact(text: string): string {
  return applyRules(text, RULES);
}

/** 仅脱敏凭据类片段（密钥/令牌/私钥/凭据键值），保留技术文档中的邮箱、电话与路径示例。 */
export function redactSecrets(text: string): string {
  return applyRules(text, SECRET_RULES);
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
