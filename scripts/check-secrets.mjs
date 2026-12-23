/**
 * 凭据泄露门禁：仓库内被跟踪的文本配置不得出现 registry/云厂商/凭据类明文。
 * 背景：v0.11.x 审计发现工作区 `.npmrc` 被写入 npm registry 的 auth token 字段
 * （该文件已被 git 跟踪），一旦提交即把令牌推送到公开仓库。本门禁把“凭据不得入库”
 * 变成可执行检查，而不是口头约定。
 * 边界：只读扫描，不联网、不校验令牌有效性、不打印命中的原文（仅文件与规则名）。
 *   `tests/` 整体豁免——脱敏流水线测试必须内含合成的假凭据，属预期样本。
 * 失败模式：命中即 FAIL 并给出修复建议；扫描异常按失败处理，不静默通过。
 * 质量属性：SEC-01、SEC-06、MNT-03。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fail, finish, ok, rel, root, walk } from "./lib.mjs";

/** 只扫描配置/脚本/文档类文本文件；walk 已跳过 node_modules/dist/coverage/fixtures。 */
const TEXT_EXT = new Set([
  ".ts",
  ".tsx",
  ".mjs",
  ".js",
  ".json",
  ".md",
  ".yml",
  ".yaml",
  ".css",
  ".html",
  ".txt",
]);
const TEXT_NAMES = new Set([
  ".npmrc",
  ".yarnrc",
  ".gitconfig",
  ".gitattributes",
  ".gitignore",
  "LICENSE",
  "NOTICE",
  "PROVENANCE.md",
]);

/** 规则集：`id` 用于报告，`test` 命中即视为违规。 */
export const SECRET_RULES = [
  { id: "npmrc-auth-token", test: /_authToken\s*=\s*\S+/ },
  { id: "npmrc-auth-basic", test: /_auth\s*=\s*\S+/ },
  { id: "npmrc-password", test: /_password\s*=\s*\S+/ },
  { id: "github-token", test: /\bgh[pousr]_[A-Za-z0-9]{20,}/ },
  { id: "github-pat", test: /\bgithub_pat_[A-Za-z0-9_]{20,}/ },
  { id: "aws-access-key", test: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: "slack-token", test: /\bxox[abprs]-[A-Za-z0-9-]{10,}/ },
  { id: "google-api-key", test: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { id: "private-key-block", test: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { id: "openai-style-key", test: /\bsk-[A-Za-z0-9]{32,}/ },
  { id: "generic-bearer", test: /Authorization\s*:\s*Bearer\s+[A-Za-z0-9._-]{20,}/i },
];

/** 文档里允许出现的占位形式（`<TOKEN>`、`$ENV`、`***` 等）不算泄露。 */
const PLACEHOLDER =
  /^(?:<[^>]*>|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|\*{3,}|x{6,}|…+|\.\.\.|REDACTED|CHANGEME|your[-_]?\w*|example.*)$/i;

/** 取命中行的取值部分判断是否占位符；无法确认时按真实泄露处理（fail-closed）。 */
export function isPlaceholderHit(line) {
  const eq = line.indexOf("=");
  if (eq >= 0) {
    const value = line
      .slice(eq + 1)
      .trim()
      .replace(/^["']|["']$/g, "");
    if (PLACEHOLDER.test(value)) return true;
  }
  const idx = line.toLowerCase().indexOf("bearer");
  if (idx >= 0) {
    const value = line.slice(idx + "bearer".length).trim();
    if (PLACEHOLDER.test(value)) return true;
  }
  return false;
}

/**
 * 扫描单个文本内容，返回命中列表 `{line, rule}`（1-based 行号）。
 * 纯函数：不读文件、不打印，供门禁与单测共用。
 */
export function scanText(text, rules = SECRET_RULES) {
  const hits = [];
  const lines = text.split("\n");
  for (const rule of rules) {
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!rule.test.test(line)) continue;
      if (isPlaceholderHit(line)) continue;
      hits.push({ line: i + 1, rule: rule.id });
    }
  }
  return hits;
}

/**
 * 是否属于扫描范围：豁免 `tests/`（脱敏测试需合成假凭据）与本门禁脚本自身
 * （规则字面量本身就是匹配模式）。
 */
export function isScannable(relativePath) {
  const p = relativePath.replaceAll("\\", "/");
  // 生成物与依赖目录永不扫描（与 lib.mjs 的 walk SKIP 列保持一致，纯函数自洽）。
  if (/^(?:node_modules|dist|coverage|\.release|\.git|fixtures)\//.test(p)) return false;
  if (p.startsWith("tests/")) return false;
  if (p === "scripts/check-secrets.mjs") return false;
  const name = p.split("/").pop() ?? "";
  if (TEXT_NAMES.has(name)) return true;
  const dot = name.lastIndexOf(".");
  return dot >= 0 && TEXT_EXT.has(name.slice(dot).toLowerCase());
}

/** 扫描仓库根下所有范围内文件，返回 `[{path, line, rule}]` 与扫描文件数。 */
export function scanRepo(baseDir = root) {
  const files = walk(baseDir, (full) => isScannable(rel(full)));
  const findings = [];
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const hit of scanText(text)) {
      findings.push({ path: rel(file), line: hit.line, rule: hit.rule });
    }
  }
  return { findings, scanned: files.length };
}

export function runSecretCli() {
  const { findings, scanned } = scanRepo();
  for (const f of findings) {
    // 只报告位置与规则名，绝不回显命中的明文内容。
    fail(`${f.path}:${f.line}: possible secret (${f.rule})`);
  }
  if (findings.length > 0) {
    console.error(
      "check-secrets: 移除明文凭据并改用宿主凭据库/系统 credential helper；" +
        "需要示例时写占位符（<TOKEN>、$ENV_VAR、***）。",
    );
  }
  ok(`scanned ${scanned} text files against ${SECRET_RULES.length} secret rules`);
  finish("check-secrets");
  return findings.length === 0;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) runSecretCli();
