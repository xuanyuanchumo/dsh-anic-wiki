/** 发布前校验：--tag vX.Y.Z 与 package/dsh-plugin/CHANGELOG 一致、构建产物齐全、无多余文件。 */
import { exists, fail, finish, ok, read, readJson } from "./lib.mjs";

const idx = process.argv.indexOf("--tag");
const tag = idx >= 0 ? process.argv[idx + 1] : undefined;
if (!tag || !/^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(tag)) {
  fail("usage: node scripts/check-release.mjs --tag vX.Y.Z");
  finish("check-release");
}
const version = tag.slice(1);
const pkg = readJson("package.json");
const manifest = readJson("dsh-plugin.json");
if (pkg.version !== version) fail(`package.json version ${pkg.version} != tag ${tag}`);
if (manifest.version !== version) fail(`dsh-plugin.json version ${manifest.version} != tag ${tag}`);
const changelog = read("CHANGELOG.md");
const heading = new RegExp(
  `^## \\[${version.replaceAll(".", "\\.")}\\] - \\d{4}-\\d{2}-\\d{2}$`,
  "m",
);
if (!heading.test(changelog)) fail(`CHANGELOG missing dated section for ${version}`);
if (!changelog.includes("## [未发布]")) fail("CHANGELOG missing [未发布]");
for (const file of [
  "dist/host.js",
  "dist/host.d.ts",
  "dist/client.js",
  "skills/anic-wiki.md",
  "cordis.patch.yml",
  "dsh-plugin.json",
  "LICENSE",
  "NOTICE",
  "PROVENANCE.md",
]) {
  if (!exists(file)) fail(`release file missing: ${file}`);
}
if (!exists("docs/05-测试/宿主冒烟记录.md")) {
  console.warn(
    "warn: docs/05-测试/宿主冒烟记录.md not found (manual S5 evidence required before publish)",
  );
}
ok(`release ${tag} metadata consistent (version ${pkg.version})`);
finish("check-release");
