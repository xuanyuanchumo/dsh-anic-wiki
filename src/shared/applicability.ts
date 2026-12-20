/**
 * 知识与经验的适用性（appliesTo）及轻量 as-of 资格评估（纯共享层，数学模型 §12.3）。
 * 边界：版本范围仅支持常见 SemVer 子集（见 applicability-range.ts）；不执行任意表达式；非法输入不猜测。
 */
import {
  APPLIES_TO_FIELD_MAX,
  compareVersions,
  isValidVersionRange,
  parseVersion,
  parseVersionRange,
  versionMatchesRange,
  type VersionRange,
  type VersionTuple,
} from "./applicability-range";

export {
  APPLIES_TO_FIELD_MAX,
  compareVersions,
  isValidVersionRange,
  parseVersion,
  parseVersionRange,
  versionMatchesRange,
};
export type { VersionRange, VersionTuple };

export interface AppliesTo {
  language?: string;
  versionRange?: string;
  environment?: string;
}

export interface QueryContext {
  language?: string;
  version?: string;
  environment?: string;
}

export interface ApplicabilityFields {
  appliesTo?: AppliesTo;
  validFrom?: string;
  validUntil?: string;
  supersededBy?: string;
}

export interface ApplicabilityCheck {
  mismatch: boolean;
  reasons: string[];
}

export interface EligibilityResult {
  eligible: boolean;
  reason?: string;
}

export const STALE_CANDIDATE_DAYS = 180;
export const VERSION_MISMATCH_PENALTY = 0.5;
// eslint-disable-next-line no-control-regex -- 有意匹配需要拒绝的控制字符
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

const LANGUAGE_ALIASES: Record<string, string> = {
  jdk: "java",
  nodejs: "node",
  "node.js": "node",
  node: "node",
  py: "python",
  ts: "typescript",
  golang: "go",
  reactjs: "react",
  "react.js": "react",
};

/** 规范化语言/环境标识（小写、去空白、常见别名收敛）。 */
export function normalizeApplicabilityToken(value: string): string {
  const lower = value.trim().toLowerCase();
  return LANGUAGE_ALIASES[lower] ?? lower;
}

export interface AppliesToValidation {
  ok: boolean;
  value?: AppliesTo | undefined;
  errors: string[];
}

/** 校验并规范化 appliesTo：仅允许白名单字段、单字段 ≤64、无控制字符、versionRange 语法合法。 */
export function validateAppliesTo(raw: unknown): AppliesToValidation {
  if (raw === undefined || raw === null) return { ok: true, errors: [] };
  if (typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, errors: ["appliesTo 必须为对象"] };
  }
  const obj = raw as Record<string, unknown>;
  const errors: string[] = [];
  const out: AppliesTo = {};
  for (const key of Object.keys(obj)) {
    if (key !== "language" && key !== "versionRange" && key !== "environment") {
      errors.push(`appliesTo 不支持字段 ${key}`);
    }
  }
  for (const key of ["language", "versionRange", "environment"] as const) {
    const v = obj[key];
    if (v === undefined || v === null) continue;
    if (typeof v !== "string") {
      errors.push(`appliesTo.${key} 必须为字符串`);
      continue;
    }
    const trimmed = v.trim();
    if (!trimmed) continue;
    if (trimmed.length > APPLIES_TO_FIELD_MAX) {
      errors.push(`appliesTo.${key} 超过 ${APPLIES_TO_FIELD_MAX} 字符`);
      continue;
    }
    if (CONTROL_RE.test(trimmed)) {
      errors.push(`appliesTo.${key} 含控制字符`);
      continue;
    }
    if (key === "versionRange") {
      if (!isValidVersionRange(trimmed)) {
        errors.push(`appliesTo.versionRange 语法非法：${trimmed}`);
        continue;
      }
      out.versionRange = trimmed;
    } else if (key === "language") {
      out.language = normalizeApplicabilityToken(trimmed);
    } else {
      out.environment = normalizeApplicabilityToken(trimmed);
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    errors: [],
    ...(Object.keys(out).length > 0 ? { value: out } : {}),
  };
}

/** 规范化 ISO 日期/时间戳为 UTC ISO 字符串；非法返回 undefined。 */
export function normalizeIsoTimestamp(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 40) return undefined;
  if (
    !/^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/.test(
      trimmed,
    )
  ) {
    return undefined;
  }
  const ms = Date.parse(
    trimmed.includes("T") || trimmed.includes(" ")
      ? trimmed.replace(" ", "T")
      : `${trimmed}T00:00:00Z`,
  );
  if (!Number.isFinite(ms)) return undefined;
  return new Date(ms).toISOString();
}

/** 页面时点资格：supersededBy 优先；validUntil<=时点或 validFrom>时点不合格（坏日期 fail-open）。 */
export function evaluateEligibility(
  fields: ApplicabilityFields,
  asOf?: string,
  nowIso: string = new Date().toISOString(),
): EligibilityResult {
  if (fields.supersededBy)
    return { eligible: false, reason: `superseded by ${fields.supersededBy}` };
  const pointRaw = asOf ?? nowIso;
  const pointMs = Date.parse(pointRaw);
  if (!Number.isFinite(pointMs)) return { eligible: true };
  if (fields.validUntil) {
    const untilMs = Date.parse(fields.validUntil);
    if (Number.isFinite(untilMs) && untilMs <= pointMs) {
      return { eligible: false, reason: `validUntil ${fields.validUntil} <= ${pointRaw}` };
    }
  }
  if (fields.validFrom) {
    const fromMs = Date.parse(fields.validFrom);
    if (Number.isFinite(fromMs) && fromMs > pointMs) {
      return {
        eligible: false,
        reason: asOf
          ? `validFrom ${fields.validFrom} > asOf ${asOf}`
          : `validFrom ${fields.validFrom} > now ${nowIso}`,
      };
    }
  }
  return { eligible: true };
}

function hasAnyContext(ctx: QueryContext | undefined): ctx is QueryContext {
  return Boolean(ctx && (ctx.language || ctx.version || ctx.environment));
}

/** 版本/语言/环境软匹配评估：不匹配只产生原因，不负责删除；上下文缺失时不误报。 */
export function evaluateApplicability(
  appliesTo: AppliesTo | undefined,
  ctx: QueryContext | undefined,
): ApplicabilityCheck {
  if (!appliesTo || !hasAnyContext(ctx)) return { mismatch: false, reasons: [] };
  const reasons: string[] = [];
  if (appliesTo.language && ctx.language) {
    const want = normalizeApplicabilityToken(appliesTo.language);
    const got = normalizeApplicabilityToken(ctx.language);
    if (want !== got) reasons.push(`language ${got} ≠ ${want}`);
  }
  if (appliesTo.versionRange && ctx.version) {
    const ok = versionMatchesRange(ctx.version, appliesTo.versionRange);
    // 查询版本无法解析或范围损坏时不误降权；语法错误由 lint/编译校验拦截。
    if (!ok && parseVersion(ctx.version) && parseVersionRange(appliesTo.versionRange)) {
      reasons.push(`version ${ctx.version} ∉ ${appliesTo.versionRange}`);
    }
  }
  if (appliesTo.environment && ctx.environment) {
    const want = normalizeApplicabilityToken(appliesTo.environment);
    const got = normalizeApplicabilityToken(ctx.environment);
    if (want !== got) reasons.push(`environment ${got} ≠ ${want}`);
  }
  return { mismatch: reasons.length > 0, reasons };
}

/** 规范化显式上下文（丢弃空值/非法字段类型，限制长度）。 */
export function sanitizeQueryContext(
  raw: Partial<Record<keyof QueryContext, unknown>> | undefined,
): QueryContext {
  const out: QueryContext = {};
  if (!raw) return out;
  for (const key of ["language", "version", "environment"] as const) {
    const v = raw[key];
    if (typeof v !== "string") continue;
    const trimmed = v.trim();
    if (!trimmed || trimmed.length > 32 || CONTROL_RE.test(trimmed)) continue;
    if (key === "version") {
      if (parseVersion(trimmed)) out.version = trimmed.replace(/^v/i, "");
    } else {
      out[key] = normalizeApplicabilityToken(trimmed);
    }
  }
  return out;
}

const INFER_PATTERNS: Array<{ language: string; re: RegExp }> = [
  { language: "java", re: /\b(?:java|jdk)\s*v?(\d{1,2})(?:\.(\d{1,2}))?/i },
  { language: "node", re: /\b(?:node(?:\.js|js)?)\s*v?(\d{1,2})(?:\.(\d{1,2}))?/i },
  { language: "python", re: /\bpython\s*v?(\d)(?:\.(\d{1,2}))?/i },
  { language: "typescript", re: /\b(?:typescript|ts)\s*v?(\d{1,2})(?:\.(\d{1,2}))?/i },
  { language: "react", re: /\breact(?:\.js|js)?\s*v?(\d{1,2})(?:\.(\d{1,2}))?/i },
  { language: "go", re: /\bgo(?:lang)?\s*v?(\d{1,2})\.(\d{1,2})/i },
];

/** 从自然语言查询中保守推断语言与版本（如 Java 17 / JDK 21 / Node 20 / Python 3.12）。 */
export function inferQueryContext(query: string, explicit?: QueryContext): QueryContext {
  const inferred: QueryContext = {};
  for (const { language, re } of INFER_PATTERNS) {
    const m = re.exec(query);
    if (!m) continue;
    inferred.language = language;
    const major = m[1];
    const minor = m[2];
    if (major) inferred.version = minor ? `${major}.${minor}` : major;
    break;
  }
  const merged: QueryContext = { ...inferred, ...sanitizeQueryContext(explicit) };
  return sanitizeQueryContext(merged);
}

/** 提案未声明字段时沿用现有页面值，避免保存/修复操作误清适用性元数据。 */
export function mergeApplicabilityFields(
  patch: ApplicabilityFields,
  current?: ApplicabilityFields,
): ApplicabilityFields {
  const out: ApplicabilityFields = {};
  const appliesTo = patch.appliesTo !== undefined ? patch.appliesTo : current?.appliesTo;
  if (appliesTo && Object.keys(appliesTo).length > 0) out.appliesTo = appliesTo;
  const validFrom = patch.validFrom !== undefined ? patch.validFrom : current?.validFrom;
  if (validFrom) out.validFrom = validFrom;
  const validUntil = patch.validUntil !== undefined ? patch.validUntil : current?.validUntil;
  if (validUntil) out.validUntil = validUntil;
  const supersededBy =
    patch.supersededBy !== undefined ? patch.supersededBy : current?.supersededBy;
  if (supersededBy) out.supersededBy = supersededBy;
  return out;
}

/** 判断页面是否缺失可用的适用性声明（健康巡检用）。 */
export function isApplicabilityMissing(appliesTo: AppliesTo | undefined): boolean {
  if (!appliesTo) return true;
  return !appliesTo.language && !appliesTo.versionRange && !appliesTo.environment;
}
