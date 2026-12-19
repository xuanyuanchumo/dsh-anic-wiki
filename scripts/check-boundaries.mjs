/** 分层边界与循环依赖检查：核心/契约/共享零宿主与 node:*；client 零 Node/Host；src 无环。 */
import fs from "node:fs";
import path from "node:path";
import { fail, finish, ok, read, rel, walk } from "./lib.mjs";

const files = walk("src", (f) => /\.(ts|tsx)$/.test(f));
const graph = new Map();

function resolveImport(from, spec) {
  if (!spec.startsWith(".")) return null;
  const base = path.resolve(path.dirname(from), spec);
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

for (const file of files) {
  const src = read(rel(file));
  const r = rel(file);
  const layer =
    r.startsWith("src/core/") || r.startsWith("src/contracts/") || r.startsWith("src/shared/")
      ? "pure"
      : r.startsWith("src/client/")
        ? "client"
        : "host";
  const specs = [...src.matchAll(/(?:from\s+|import\s*\(\s*)["']([^"']+)["']/g)].map((m) => m[1]);
  const deps = [];
  for (const spec of specs) {
    if (layer === "pure") {
      if (
        spec.startsWith("node:") ||
        spec.startsWith("@deepseek-ai/") ||
        spec === "react" ||
        spec.startsWith("react/")
      ) {
        fail(`${r}: pure layer must not import ${spec}`);
      }
      if (/^\.\.\/(host|adapters|stores|engines|tools|client|commands|config|index)/.test(spec)) {
        fail(`${r}: pure layer must not import ${spec}`);
      }
    }
    if (layer === "client") {
      if (spec.startsWith("node:") || spec.startsWith("@deepseek-ai/"))
        fail(`${r}: client must not import ${spec}`);
      if (/^\.\.\/(host|adapters|stores|engines|tools|commands|config|index)/.test(spec)) {
        fail(`${r}: client must not import ${spec}`);
      }
      if (spec === "react-dom" || spec.startsWith("react-dom/"))
        fail(`${r}: client uses react-dom (${spec})`);
    }
    const target = resolveImport(file, spec);
    if (target) deps.push(target);
  }
  graph.set(file, deps);
}

const state = new Map();
function visit(node, stack) {
  if (state.get(node) === 2) return;
  if (state.get(node) === 1) {
    const cycle = [...stack.slice(stack.indexOf(node)), node].map((f) => rel(f)).join(" -> ");
    fail(`import cycle: ${cycle}`);
    return;
  }
  state.set(node, 1);
  for (const dep of graph.get(node) ?? []) visit(dep, [...stack, node]);
  state.set(node, 2);
}
for (const file of files) visit(file, []);

const externals = [...graph.keys()];
ok(`checked ${externals.length} source files, ${files.length} graph nodes`);
finish("check-boundaries");
