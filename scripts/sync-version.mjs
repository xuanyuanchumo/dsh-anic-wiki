/** 双轨版本校验：包轨（package/dsh-plugin/CHANGELOG）与文档轨（doc-manifest/frontmatter/README）。 */
import { frontmatter, fail, finish, ok, read, readJson, exists } from "./lib.mjs";

const pkg = readJson("package.json");
const manifest = readJson("dsh-plugin.json");
const changelog = read("CHANGELOG.md");
const sectionMatch = /^## \[(\d+\.\d+\.\d+[^\]]*)\]/m.exec(changelog);
if (!sectionMatch) fail("CHANGELOG has no [x.y.z] version section");
else if (sectionMatch[1] !== pkg.version) {
  fail(`CHANGELOG latest version ${sectionMatch[1]} != package.json ${pkg.version}`);
}
if (manifest.version !== pkg.version) fail("dsh-plugin.json version mismatch package.json");
if (!changelog.includes("## [未发布]")) fail("CHANGELOG missing [未发布] section");
const unreleasedCount = (changelog.match(/^## \[未发布\]/gm) ?? []).length;
if (unreleasedCount !== 1) fail(`CHANGELOG must have exactly one [未发布], got ${unreleasedCount}`);
ok(`package track ${pkg.version}`);

const docManifest = readJson("docs/doc-manifest.json");
const docVersion = docManifest.docVersion;
if (!docVersion) fail("doc-manifest.json missing docVersion");
for (const entry of docManifest.docs ?? []) {
  if (!exists(entry.path)) {
    fail(`manifest doc missing: ${entry.path}`);
    continue;
  }
  const fm = frontmatter(read(entry.path));
  if (!fm) {
    fail(`${entry.path} missing frontmatter`);
    continue;
  }
  if (fm.version !== docVersion) fail(`${entry.path} version ${fm.version} != ${docVersion}`);
  if (entry.version && entry.version !== docVersion) {
    fail(`manifest entry ${entry.id} version ${entry.version} != ${docVersion}`);
  }
}
const rootReadme = read("README.md");
if (!rootReadme.includes(docVersion)) fail(`README.md does not mention docVersion ${docVersion}`);
ok(`docs track ${docVersion} (${(docManifest.docs ?? []).length} docs)`);

const versionTs = read("src/version.ts");
const tsMatch = /PLUGIN_VERSION\s*=\s*["']([^"']+)["']/.exec(versionTs);
if (!tsMatch || tsMatch[1] !== pkg.version) {
  fail(`src/version.ts PLUGIN_VERSION != ${pkg.version}`);
}
finish("sync-version");
