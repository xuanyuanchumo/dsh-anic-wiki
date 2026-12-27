/** 行尾与编码门禁：文本 LF、UTF-8 无 BOM；Markdown 无尾随空格。 */
import fs from "node:fs";
import path from "node:path";
import { fail, finish, ok, rel, root } from "./lib.mjs";

// .audit 为审计中间产物（一次性脚本与报告，不入库），不参与门禁；
// 与 .prettierignore 和 vite.config.ts 的 lint.ignorePatterns 保持一致。
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "coverage", ".release", ".audit"]);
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
  ".gitignore",
  ".gitattributes",
  ".npmrc",
  ".prettierignore",
  "LICENSE",
  "NOTICE",
  "PROVENANCE.md",
]);

function isText(name) {
  if (TEXT_NAMES.has(name)) return true;
  if (name.endsWith(".tsbuildinfo")) return false;
  if (name.includes("pnpm-lock")) return false;
  return TEXT_EXT.has(path.extname(name));
}

let checked = 0;
function scan(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      scan(full);
      continue;
    }
    if (!isText(entry.name)) continue;
    const buf = fs.readFileSync(full);
    const r = rel(full);
    checked += 1;
    if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
      fail(`${r}: UTF-8 BOM not allowed`);
    }
    const text = buf.toString("utf8");
    if (text.includes("\r\n") || text.includes("\r"))
      fail(`${r}: CR/CRLF line endings (LF required)`);
    if (entry.name.endsWith(".md")) {
      const lines = text.split("\n");
      lines.forEach((line, idx) => {
        if (/[ \t]+$/.test(line)) fail(`${r}:${idx + 1}: trailing whitespace in Markdown`);
      });
    }
  }
}
scan(root);
ok(`checked ${checked} text files (LF, UTF-8 no BOM, Markdown trailing whitespace)`);
finish("verify-eol");
