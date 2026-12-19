/** 零依赖门禁脚本公共工具（Node 22+ 可运行，不引入 TS 运行时）。 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function abs(p) {
  return path.isAbsolute(p) ? p : path.join(root, p);
}

export function read(p) {
  return fs.readFileSync(abs(p), "utf8");
}

export function exists(p) {
  return fs.existsSync(abs(p));
}

export function readJson(p) {
  return JSON.parse(read(p));
}

export function rel(p) {
  return path.relative(root, p).replaceAll("\\", "/");
}

const SKIP = new Set(["node_modules", ".git", "dist", "coverage", ".release", "fixtures"]);

export function walk(dir = "src", filter = () => true, out = []) {
  const base = abs(dir);
  if (!fs.existsSync(base)) return out;
  for (const entry of fs.readdirSync(base, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = path.join(base, entry.name);
    if (entry.isDirectory()) walk(full, filter, out);
    else if (filter(full)) out.push(full);
  }
  return out;
}

export function fail(msg) {
  console.error(`FAIL ${msg}`);
  process.exitCode = 1;
}

export function ok(msg) {
  console.log(`ok ${msg}`);
}

export function finish(name) {
  if (process.exitCode) {
    console.error(`${name}: failed`);
    process.exit(process.exitCode);
  }
  console.log(`${name}: passed`);
}

export function run(cmd, args, opts = {}) {
  const isWin = process.platform === "win32";
  // Windows 下 shell:true 会把带空格的绝对路径（如 node.exe 位于 "User Data" 目录）按空格截断，需先加引号。
  const safeCmd = isWin && /\s/.test(cmd) && !cmd.startsWith('"') ? `"${cmd}"` : cmd;
  const result = spawnSync(safeCmd, args, {
    cwd: root,
    stdio: "inherit",
    shell: isWin,
    ...opts,
  });
  return result.status ?? 1;
}

export function frontmatter(text) {
  if (!text.startsWith("---\n")) return null;
  const end = text.indexOf("\n---\n", 4);
  if (end < 0) return null;
  const raw = text.slice(4, end);
  const data = {};
  let key = "";
  for (const line of raw.split("\n")) {
    const item = /^\s+-\s+(.*)$/.exec(line);
    if (item && key) {
      if (!Array.isArray(data[key])) data[key] = [];
      data[key].push(item[1].trim());
      continue;
    }
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (!kv) continue;
    key = kv[1];
    const value = kv[2].trim();
    if (value === "") data[key] = [];
    else if (value.startsWith("[") && value.endsWith("]")) {
      data[key] = value
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else data[key] = value.replace(/^["']|["']$/g, "");
  }
  return data;
}

export function stripFences(text) {
  return text.replaceAll(/```[\s\S]*?```/g, "");
}
