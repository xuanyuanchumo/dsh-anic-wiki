/** 安装与发布元数据校验：engines/peer 无上界、peer 同步进 dev、files 白名单、零运行时依赖、无原生模块。 */
import fs from "node:fs";
import { exists, fail, finish, ok, readJson } from "./lib.mjs";

const pkg = readJson("package.json");
const isUpper = (v) => /(<|<=|\^|~)/.test(v);
if (!pkg.engines?.dsh?.startsWith(">=") || isUpper(pkg.engines.dsh)) {
  fail(`engines.dsh must be lower-bound only, got ${pkg.engines?.dsh}`);
}
if (!pkg.engines?.node?.startsWith(">=") || isUpper(pkg.engines.node)) {
  fail(`engines.node must be lower-bound only, got ${pkg.engines?.node}`);
}
if (pkg.dependencies && Object.keys(pkg.dependencies).length > 0) {
  fail("dependencies must be empty");
}
const peers = pkg.peerDependencies ?? {};
const meta = pkg.peerDependenciesMeta ?? {};
const dev = pkg.devDependencies ?? {};
for (const [name, range] of Object.entries(peers)) {
  const allowed = name.startsWith("@deepseek-ai/") || name === "react" || name === "react-dom";
  if (!allowed) fail(`unexpected peer ${name}`);
  if (!range.startsWith(">=") || isUpper(range))
    fail(`peer ${name} must be lower-bound only (${range})`);
  if (meta[name]?.optional !== true) fail(`peer ${name} must be optional`);
  if (!(name in dev)) fail(`peer ${name} must also be in devDependencies`);
}
if (!pkg.dsh?.bundle?.patch) fail("dsh.bundle.patch missing");
if (!exists(pkg.dsh.bundle.patch.replace(/^\.\//, "")))
  fail(`patch file missing: ${pkg.dsh.bundle.patch}`);
if (pkg.dsh?.client?.platform !== "web" || !Array.isArray(pkg.dsh?.client?.inject)) {
  fail("dsh.client must have platform web + inject[]");
}
if (pkg.type !== "module") fail("type must be module");
if (pkg.main !== "./dist/host.js" || pkg.types !== "./dist/host.d.ts") fail("main/types mismatch");
if (pkg.exports?.["."]?.default !== "./dist/host.js") fail("exports['.'] default mismatch");
if (pkg.exports?.["./client"]?.default !== "./dist/client.js")
  fail("exports['./client'] default mismatch");
const files = pkg.files ?? [];
for (const needed of [
  "dist/",
  "skills/",
  "cordis.patch.yml",
  "dsh-plugin.json",
  "README.md",
  "CHANGELOG.md",
  "LICENSE",
  "NOTICE",
  "PROVENANCE.md",
]) {
  if (!files.includes(needed)) fail(`files whitelist missing ${needed}`);
}
for (const bad of [
  "src",
  "src/",
  "tests",
  "tests/",
  "scripts",
  "scripts/",
  "docs",
  "docs/",
  "packs",
  "packs/",
  "node_modules",
]) {
  if (files.includes(bad)) fail(`files whitelist must not include ${bad}`);
}
for (const script of [
  "build",
  "verify",
  "selfcheck",
  "check:build",
  "validate:manifest",
  "version:check",
  "pack:starter",
]) {
  if (!pkg.scripts?.[script]) fail(`package.json scripts missing ${script}`);
}
if (typeof pkg.scripts?.prepare === "string" && pkg.scripts.prepare.trim() !== "") {
  fail(
    "scripts.prepare must stay unset: pnpm always requires allowBuilds for git-hosted packages with prepare; ship committed dist/ instead",
  );
}
for (const name of Object.keys(peers)) {
  const dir = `node_modules/${name}/package.json`;
  if (exists(dir)) {
    const p = readJson(dir);
    if (p.gypfile || (p.scripts && (p.scripts.install || p.scripts.postinstall))) {
      fail(`native/install-script peer not allowed: ${name}`);
    }
  }
}
if (fs.existsSync("node_modules") && pkg.optionalDependencies)
  fail("optionalDependencies not expected");
ok(`install metadata ok: ${Object.keys(peers).join(", ")}`);
finish("check-install");
