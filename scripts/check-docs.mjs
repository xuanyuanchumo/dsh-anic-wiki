/** 文档集校验：frontmatter 必填、清单一致、相对链接可达、source_of_truth 存在。 */
import fs from "node:fs";
import path from "node:path";
import {
  abs,
  exists,
  fail,
  finish,
  frontmatter,
  ok,
  read,
  readJson,
  rel,
  root,
  stripFences,
} from "./lib.mjs";

const manifest = readJson("docs/doc-manifest.json");
const listed = new Set();
const required = [
  "title",
  "doc_id",
  "status",
  "version",
  "updated",
  "owner",
  "source_of_truth",
  "derived_from",
];
for (const entry of manifest.docs ?? []) {
  listed.add(entry.path);
  if (!exists(entry.path)) {
    fail(`missing listed doc ${entry.path}`);
    continue;
  }
  const text = read(entry.path);
  const fm = frontmatter(text);
  if (!fm) {
    fail(`${entry.path}: missing frontmatter`);
    continue;
  }
  for (const key of required) {
    if (!(key in fm)) fail(`${entry.path}: frontmatter missing ${key}`);
  }
  if (entry.id && fm.doc_id !== entry.id)
    fail(`${entry.path}: doc_id ${fm.doc_id} != manifest ${entry.id}`);
  if (entry.version && fm.version !== entry.version) {
    fail(`${entry.path}: version ${fm.version} != manifest ${entry.version}`);
  }
  const refs = Array.isArray(fm.source_of_truth) ? fm.source_of_truth : [];
  for (const ref of refs) {
    if (/^https?:\/\//.test(ref)) continue;
    if (!exists(ref)) fail(`${entry.path}: source_of_truth missing ${ref}`);
  }
  const body = stripFences(text);
  const linkRe = /\[[^\]]*\]\(([^)]+)\)/g;
  for (const match of body.matchAll(linkRe)) {
    let target = match[1].trim().split(/\s+/)[0].replace(/^<|>$/g, "");
    if (!target || target.startsWith("#") || /^(https?:|mailto:)/.test(target)) continue;
    target = target.split("#")[0];
    try {
      target = decodeURIComponent(target);
    } catch {
      // keep raw target
    }
    const resolved = target.startsWith("/")
      ? path.join(root, target)
      : path.resolve(path.dirname(abs(entry.path)), target);
    if (!fs.existsSync(resolved)) fail(`${entry.path}: broken link ${match[1]}`);
  }
}
const allDocs = [];
const walkDocs = (dir) => {
  for (const item of fs.readdirSync(abs(dir), { withFileTypes: true })) {
    const full = path.join(abs(dir), item.name);
    if (item.isDirectory()) walkDocs(rel(full));
    else if (item.name.endsWith(".md")) allDocs.push(rel(full));
  }
};
walkDocs("docs");
for (const doc of allDocs) {
  if (!listed.has(doc)) fail(`doc not registered in manifest: ${doc}`);
}
for (const section of manifest.sections ?? []) {
  for (const doc of section.docs ?? []) {
    if (!listed.has(doc)) fail(`section references unlisted doc: ${doc}`);
  }
}
ok(`${listed.size} manifest docs, ${allDocs.length} markdown docs under docs/`);
finish("check-docs");
