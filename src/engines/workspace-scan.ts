/**
 * 工作区事实基线种子（愿景 2）：经 FileGuard 扫描当前工作区结构化文件，生成可追溯的 workspace_scan 证据文本。
 * 职责：读取 package.json / README.md / AGENTS.md / docs 一级 .md 清单 → 确定性摘要与 workspaceHash。
 * 边界：只读、不跟随符号链接、单文件限长；不写 Vault/索引；不把本地绝对路径写入结果。
 * 失败模式：工作区根不可读抛 AW_NOT_FOUND；没有任何可扫描文件抛 AW_IMPORT_UNSUPPORTED。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { DomainError } from "../contracts/errors";
import { canonicalJson, sha256Hex } from "../core/hash";
import { sanitizeInlineText, sanitizeUntrusted, truncateSafe } from "../core/sanitize";
import type { DocumentSourceMeta } from "../contracts/ports";
import type { FileGuard } from "../stores/file-guard";

const MAX_META_FILE_BYTES = 256 * 1024;
const MAX_DOC_LIST = 50;

export interface WorkspaceBaseline {
  docId: string;
  sourceName: string;
  sourcePath: string;
  text: string;
  sourceMeta: DocumentSourceMeta;
  workspaceHash: string;
  scannedFiles: string[];
}

async function safeRead(guard: FileGuard, file: string): Promise<string | undefined> {
  try {
    return await guard.readTextIfExists(file, { maxBytes: MAX_META_FILE_BYTES });
  } catch {
    // 符号链接/越界/超限等受守卫拒绝的文件视为不可扫描，不让单个文件阻断基线
    return undefined;
  }
}

function extractHeadings(markdown: string): string[] {
  const out: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const m = /^(#{1,3})\s+(.+)$/.exec(line.trim());
    if (!m) continue;
    const label = sanitizeInlineText(m[2] ?? "", 100);
    if (label && !out.includes(label)) out.push(label);
    if (out.length >= 12) break;
  }
  return out;
}

function extractExcerpt(markdown: string, limit = 400): string {
  const body = markdown
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  return truncateSafe(sanitizeUntrusted(body), limit, "…");
}

function parsePackageJson(raw: string | undefined): {
  name?: string;
  version?: string;
  description?: string;
  scripts: string[];
  dependencies: string[];
  valid: boolean;
} {
  if (raw === undefined) return { scripts: [], dependencies: [], valid: false };
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      return { scripts: [], dependencies: [], valid: false };
    }
    const str = (v: unknown, max: number): string | undefined =>
      typeof v === "string" && v.trim() ? sanitizeInlineText(v, max) : undefined;
    const scriptNames =
      obj.scripts && typeof obj.scripts === "object" && !Array.isArray(obj.scripts)
        ? Object.keys(obj.scripts as Record<string, unknown>).slice(0, 30)
        : [];
    const depNames = new Set<string>();
    for (const key of ["dependencies", "devDependencies", "peerDependencies"] as const) {
      const block = obj[key];
      if (!block || typeof block !== "object" || Array.isArray(block)) continue;
      for (const dep of Object.keys(block as Record<string, unknown>)) {
        if (dep.length <= 80) depNames.add(dep);
      }
    }
    const out: {
      name?: string;
      version?: string;
      description?: string;
      scripts: string[];
      dependencies: string[];
      valid: boolean;
    } = {
      scripts: scriptNames,
      dependencies: Array.from(depNames).sort().slice(0, 40),
      valid: true,
    };
    const name = str(obj.name, 120);
    const version = str(obj.version, 40);
    const description = str(obj.description, 240);
    if (name) out.name = name;
    if (version) out.version = version;
    if (description) out.description = description;
    return out;
  } catch {
    return { scripts: [], dependencies: [], valid: false };
  }
}

/** 扫描工作区并生成确定性基线文本与元数据（同一输入内容产生同一 workspaceHash）。 */
export async function scanWorkspaceBaseline(
  guard: FileGuard,
  cwd: string,
  nowIso: string,
): Promise<WorkspaceBaseline> {
  let realRoot: string;
  try {
    realRoot = await fs.realpath(path.resolve(cwd));
  } catch {
    throw new DomainError(
      "AW_NOT_FOUND",
      "当前工作区目录不存在或不可读",
      "确认会话工作目录存在后重试",
    );
  }
  const packageRaw = await safeRead(guard, path.join(realRoot, "package.json"));
  const readmeRaw = await safeRead(guard, path.join(realRoot, "README.md"));
  const agentsRaw = await safeRead(guard, path.join(realRoot, "AGENTS.md"));
  let docFiles: string[] = [];
  try {
    const entries = await guard.listDir(path.join(realRoot, "docs"));
    docFiles = entries
      .filter((name) => /\.(md|markdown)$/i.test(name) && !name.startsWith("."))
      .map((name) => sanitizeInlineText(name, 120))
      .filter((name) => name.length > 0)
      .sort()
      .slice(0, MAX_DOC_LIST);
  } catch {
    docFiles = [];
  }
  const pkg = parsePackageJson(packageRaw);
  const scannedFiles: string[] = [];
  if (packageRaw !== undefined) scannedFiles.push("package.json");
  if (readmeRaw !== undefined) scannedFiles.push("README.md");
  if (agentsRaw !== undefined) scannedFiles.push("AGENTS.md");
  for (const f of docFiles) scannedFiles.push(`docs/${f}`);
  if (scannedFiles.length === 0) {
    throw new DomainError(
      "AW_IMPORT_UNSUPPORTED",
      "当前工作区未发现可扫描的事实基线文件（package.json / README.md / AGENTS.md / docs/*.md）",
      "在工作区根目录提供其中任一结构化文件后重试",
    );
  }
  const workspaceName = pkg.name ?? sanitizeInlineText(path.basename(realRoot), 120) ?? "workspace";
  const workspaceHash = sha256Hex(
    canonicalJson({
      packageHash: packageRaw !== undefined ? sha256Hex(packageRaw) : null,
      readmeHash: readmeRaw !== undefined ? sha256Hex(readmeRaw) : null,
      agentsHash: agentsRaw !== undefined ? sha256Hex(agentsRaw) : null,
      docs: docFiles,
    }),
  );
  const lines: string[] = [
    `# 工作区事实基线：${workspaceName}`,
    "",
    "> 该文档由插件按当前工作区结构化文件自动扫描生成（sourceType=workspace_scan），仅作为项目 LLM Wiki 的事实锚点证据，不绕过编译校验与审批。",
    "",
    "## 项目元数据",
    `- workspaceName: ${workspaceName}`,
    `- workspaceHash: ${workspaceHash}`,
    `- scannedFiles: ${scannedFiles.join(", ")}`,
  ];
  if (packageRaw !== undefined) {
    if (pkg.valid) {
      lines.push(`- package.version: ${pkg.version ?? "（未声明）"}`);
      if (pkg.description) lines.push(`- package.description: ${pkg.description}`);
      if (pkg.scripts.length) lines.push(`- scripts: ${pkg.scripts.join(", ")}`);
      if (pkg.dependencies.length) lines.push(`- dependencies: ${pkg.dependencies.join(", ")}`);
    } else {
      lines.push("- package.json: 存在但解析失败（非合法 JSON 对象）");
    }
  }
  if (readmeRaw !== undefined) {
    const headings = extractHeadings(readmeRaw);
    const excerpt = extractExcerpt(readmeRaw);
    lines.push("", "## README.md 摘要");
    if (headings.length) lines.push(`- headings: ${headings.join(" / ")}`);
    if (excerpt) lines.push(`- excerpt: ${excerpt.replace(/\n+/g, " ")}`);
  }
  if (agentsRaw !== undefined) {
    const headings = extractHeadings(agentsRaw);
    const excerpt = extractExcerpt(agentsRaw);
    lines.push("", "## AGENTS.md 摘要");
    if (headings.length) lines.push(`- headings: ${headings.join(" / ")}`);
    if (excerpt) lines.push(`- excerpt: ${excerpt.replace(/\n+/g, " ")}`);
  }
  if (docFiles.length) {
    lines.push("", "## docs/ 文档清单", ...docFiles.map((f) => `- docs/${f}`));
  }
  const text = `${lines.join("\n")}\n`;
  const docId = sha256Hex(`workspace:${realRoot}`).slice(0, 16);
  const sourceMeta: DocumentSourceMeta = {
    workspaceName,
    workspaceHash,
    capturedAt: nowIso,
    scannedFiles,
  };
  return {
    docId,
    sourceName: `workspace-baseline-${workspaceName}.md`.slice(0, 200),
    sourcePath: `workspace:${docId}`,
    text,
    sourceMeta,
    workspaceHash,
    scannedFiles,
  };
}
