/**
 * 适用性版本范围解析与匹配（SemVer 子集，纯函数；从 applicability.ts 拆出以控制文件规模）。
 * 边界：支持比较符/caret/tilde/x 通配/分段/`||`；拒绝任意表达式；非法语法不猜测。
 */

export const APPLIES_TO_FIELD_MAX = 64;
export type VersionTuple = [number, number, number, number];
type ComparatorOp = ">=" | "<=" | ">" | "<" | "=";
interface Comparator {
  op: ComparatorOp;
  version: VersionTuple;
}
type VersionBranch = Comparator[];
export interface VersionRange {
  branches: VersionBranch[];
}

const cache = new Map<string, VersionRange | null>();
const CACHE_LIMIT = 256;

/** 解析 1–4 段数字版本（允许前导 v）；拒绝预发布标签与其它字符。 */
export function parseVersion(input: string): VersionTuple | undefined {
  const s = input.trim().replace(/^v/i, "");
  if (!/^\d+(?:\.\d+){0,3}$/.test(s)) return undefined;
  const parts = s.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.some((n) => !Number.isSafeInteger(n) || n < 0)) return undefined;
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0, parts[3] ?? 0];
}

export function compareVersions(a: VersionTuple, b: VersionTuple): number {
  for (let i = 0; i < 4; i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

function tokenizeBranch(branch: string): string[] {
  return branch
    .replace(/(>=|<=|>|<|=|\^|~)\s+/g, "$1")
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
}

function parseComparatorToken(token: string): Comparator[] | undefined {
  const t = token.trim();
  const opMatch = /^(>=|<=|>|<|=)(.+)$/.exec(t);
  if (opMatch) {
    const version = parseVersion(opMatch[2] ?? "");
    if (!version) return undefined;
    return [{ op: opMatch[1] as ComparatorOp, version }];
  }
  const caret = /^\^(.+)$/.exec(t);
  if (caret) {
    const raw = caret[1] ?? "";
    const parts = raw.split(".");
    if (parts.length === 0 || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) {
      return undefined;
    }
    const nums = parts.map((p) => Number.parseInt(p, 10));
    const lower = parseVersion(raw);
    if (!lower) return undefined;
    const major = nums[0] ?? 0;
    const minor = nums[1] ?? 0;
    let upper: VersionTuple;
    if (major > 0) upper = [major + 1, 0, 0, 0];
    // 与 SemVer caret 语义对齐：^0 视为 0.x（上界 1.0.0），^0.0 视为 0.0.x（上界 0.1.0），
    // 仅完整三段且 minor=0 的 ^0.0.x 才锁定到下一个 patch。
    else if (nums.length === 1) upper = [1, 0, 0, 0];
    else if (minor > 0 || nums.length === 2) upper = [0, minor + 1, 0, 0];
    else upper = [0, 0, (nums[2] ?? 0) + 1, 0];
    return [
      { op: ">=", version: lower },
      { op: "<", version: upper },
    ];
  }
  const tilde = /^~(.+)$/.exec(t);
  if (tilde) {
    const raw = tilde[1] ?? "";
    const parts = raw.split(".");
    if (parts.length === 0 || parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) {
      return undefined;
    }
    const nums = parts.map((p) => Number.parseInt(p, 10));
    const lower = parseVersion(raw);
    if (!lower) return undefined;
    const major = nums[0] ?? 0;
    const minor = nums[1] ?? 0;
    let upper: VersionTuple;
    if (parts.length === 1) upper = [major + 1, 0, 0, 0];
    else if (parts.length === 2) upper = [major, minor + 1, 0, 0];
    else upper = [major, minor + 1, 0, 0];
    return [
      { op: ">=", version: lower },
      { op: "<", version: upper },
    ];
  }
  if (/^(?:[xX*]|\d+(?:\.(?:\d+|[xX*])){0,3})$/.test(t)) {
    if (t === "*" || t === "x" || t === "X") return [];
    const rawParts = t.split(".");
    const wildcardIndex = rawParts.findIndex((p) => p === "x" || p === "X" || p === "*");
    if (wildcardIndex >= 0) {
      // 通配符只能作为尾段出现（1.x / 1.x.x）；1.x.3 这类中间通配属于非法语法。
      if (rawParts.slice(wildcardIndex).some((p) => p !== "x" && p !== "X" && p !== "*")) {
        return undefined;
      }
      const fixed = rawParts.slice(0, wildcardIndex);
      if (fixed.some((p) => !/^\d+$/.test(p))) return undefined;
      const nums = fixed.map((p) => Number.parseInt(p, 10));
      const lowerParts: number[] = [nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0, 0];
      const upperParts: number[] = [...lowerParts];
      if (wildcardIndex === 0 || nums.length === 0) return [];
      upperParts[nums.length - 1] = (upperParts[nums.length - 1] ?? 0) + 1;
      for (let i = nums.length; i < 4; i += 1) upperParts[i] = 0;
      return [
        { op: ">=", version: lowerParts as VersionTuple },
        { op: "<", version: upperParts as VersionTuple },
      ];
    }
    const segs = rawParts.map((p) => Number.parseInt(p, 10));
    if (segs.length === 1) {
      const major = segs[0] ?? 0;
      return [
        { op: ">=", version: [major, 0, 0, 0] },
        { op: "<", version: [major + 1, 0, 0, 0] },
      ];
    }
    if (segs.length === 2) {
      const major = segs[0] ?? 0;
      const minor = segs[1] ?? 0;
      return [
        { op: ">=", version: [major, minor, 0, 0] },
        { op: "<", version: [major, minor + 1, 0, 0] },
      ];
    }
    const exact = parseVersion(t);
    return exact ? [{ op: "=", version: exact }] : undefined;
  }
  return undefined;
}

/** 解析版本范围（`||` 为或，分支内空白/逗号为与）；任何非法语法整体返回 undefined。 */
export function parseVersionRange(range: string): VersionRange | undefined {
  const key = range.trim();
  if (!key || key.length > APPLIES_TO_FIELD_MAX) return undefined;
  if (cache.has(key)) return cache.get(key) ?? undefined;
  const branchesRaw = key.split("||");
  const branches: VersionBranch[] = [];
  let ok = branchesRaw.length > 0;
  for (const rawBranch of branchesRaw) {
    const tokens = tokenizeBranch(rawBranch);
    if (tokens.length === 0) {
      ok = false;
      break;
    }
    const branch: VersionBranch = [];
    for (const token of tokens) {
      const parsed = parseComparatorToken(token);
      if (!parsed) {
        ok = false;
        break;
      }
      branch.push(...parsed);
    }
    if (!ok) break;
    branches.push(branch);
  }
  const result = ok ? { branches } : null;
  if (cache.size >= CACHE_LIMIT) cache.clear();
  cache.set(key, result);
  return result ?? undefined;
}

export function isValidVersionRange(range: string): boolean {
  return parseVersionRange(range) !== undefined;
}

function comparatorMatches(version: VersionTuple, comp: Comparator): boolean {
  const c = compareVersions(version, comp.version);
  switch (comp.op) {
    case ">=":
      return c >= 0;
    case "<=":
      return c <= 0;
    case ">":
      return c > 0;
    case "<":
      return c < 0;
    default:
      return c === 0;
  }
}

export function versionMatchesRange(version: string, range: string): boolean {
  const parsedVersion = parseVersion(version);
  const parsedRange = parseVersionRange(range);
  if (!parsedVersion || !parsedRange) return false;
  return parsedRange.branches.some((branch) =>
    branch.every((c) => comparatorMatches(parsedVersion, c)),
  );
}
