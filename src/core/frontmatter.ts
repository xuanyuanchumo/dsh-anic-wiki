/**
 * 轻量 frontmatter 解析/序列化。
 * 职责：Vault 页面元数据读写；支持字符串、数字、布尔、行内数组、行内对象（JSON）、块数组与单层块映射（如 appliesTo）。
 * 边界：只实现 YAML 子集，不引第三方 YAML 库；不执行任意标签/锚点。
 * 失败模式：缺失/损坏 frontmatter 返回空 data + 原文 body。
 * 质量属性：REL-04、SEC-06、MNT-02。
 */
export interface FrontmatterResult {
  data: Record<string, unknown>;
  body: string;
  bodyStart: number;
}

function unquote(raw: string): string {
  const s = raw.trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    if (s.startsWith('"')) {
      try {
        return JSON.parse(s) as string;
      } catch {
        return s.slice(1, -1);
      }
    }
    return s.slice(1, -1).replaceAll("''", "'");
  }
  return s;
}

function parseScalar(raw: string): unknown {
  const s = raw.trim();
  if (s === "") return "";
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null" || s === "~") return null;
  if (s.startsWith("[") && s.endsWith("]")) {
    const inner = s.slice(1, -1).trim();
    if (inner === "") return [];
    try {
      const parsed: unknown = JSON.parse(s);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // fall through to comma split
    }
    return inner.split(",").map((part) => unquote(part));
  }
  if (s.startsWith("{") && s.endsWith("}")) {
    try {
      const parsed: unknown = JSON.parse(s);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
    } catch {
      // fall through to string scalar
    }
  }
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return unquote(s);
}

export function parseFrontmatter(markdown: string): FrontmatterResult {
  const normalized = markdown.startsWith("\ufeff") ? markdown.slice(1) : markdown;
  if (!normalized.startsWith("---\n") && !normalized.startsWith("---\r\n")) {
    return { data: {}, body: normalized, bodyStart: 0 };
  }
  const endMatch = /\r?\n---(?:\r?\n|$)/.exec(normalized.slice(4));
  if (!endMatch || endMatch.index === undefined)
    return { data: {}, body: normalized, bodyStart: 0 };
  const closeStart = 4 + endMatch.index;
  const header = normalized.slice(4, closeStart);
  let bodyStart = 4 + endMatch.index + endMatch[0].length;
  // 序列化器在闭合分隔线后输出一个空行作为分隔；解析时剥离该单个空行，
  // 使正文与 contentHash 计算基准一致（保留正文自身的前导空行）。
  if (normalized.startsWith("\r\n", bodyStart)) bodyStart += 2;
  else if (normalized.startsWith("\n", bodyStart)) bodyStart += 1;
  const body = normalized.slice(bodyStart);
  const data: Record<string, unknown> = {};
  let currentKey: string | null = null;
  for (const line of header.split(/\r?\n/)) {
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    const item = /^\s*-\s+(.*)$/.exec(line);
    if (item && currentKey) {
      const existing = data[currentKey];
      if (Array.isArray(existing)) existing.push(parseScalar(item[1] ?? ""));
      else if (existing === undefined || existing === null)
        data[currentKey] = [parseScalar(item[1] ?? "")];
      continue;
    }
    // 单层块映射：`appliesTo:` 后跟缩进的 `language: Java` / `versionRange: ">=17 <21"` 行。
    const nested = /^\s+([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (nested && currentKey) {
      const existing = data[currentKey];
      if (Array.isArray(existing) && existing.length === 0) {
        data[currentKey] = { [nested[1]!]: parseScalar(nested[2] ?? "") };
      } else if (existing && typeof existing === "object" && !Array.isArray(existing)) {
        (existing as Record<string, unknown>)[nested[1]!] = parseScalar(nested[2] ?? "");
      }
      continue;
    }
    const pair = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (!pair) continue;
    const key = pair[1]!;
    const value = (pair[2] ?? "").trim();
    currentKey = key;
    data[key] = value === "" ? [] : parseScalar(value);
  }
  return { data, body, bodyStart };
}

function scalarToYaml(value: unknown): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number" || typeof value === "boolean" || value === null)
    return String(value);
  if (Array.isArray(value)) return `[${value.map((v) => scalarToYaml(v)).join(", ")}]`;
  return JSON.stringify(value);
}

/** 按给定键顺序输出 frontmatter；未列出的键按字母序追加。 */
export function serializeFrontmatter(
  data: Record<string, unknown>,
  body: string,
  keyOrder: string[] = [],
): string {
  const keys = [
    ...keyOrder.filter((k) => data[k] !== undefined),
    ...Object.keys(data)
      .filter((k) => !keyOrder.includes(k))
      .sort(),
  ];
  const lines = keys.map((k) => `${k}: ${scalarToYaml(data[k])}`);
  return `---\n${lines.join("\n")}\n---\n\n${body.replace(/^\n+/, "").replace(/\n*$/, "\n")}`;
}
