/** 校验 dsh-plugin.json：权限最小化、原因含 anic-wiki、版本一致、入口/facets 合法。 */
import { fail, finish, ok, readJson } from "./lib.mjs";

let manifest;
try {
  manifest = readJson("dsh-plugin.json");
} catch (err) {
  fail(`dsh-plugin.json parse error: ${String(err)}`);
  finish("validate-manifest");
}
const pkg = readJson("package.json");
if (manifest.id !== "dsh-anic-wiki") fail("manifest.id must be dsh-anic-wiki");
if (manifest.name !== "dsh-anic-wiki") fail("manifest.name must be dsh-anic-wiki");
if (manifest.version !== pkg.version) {
  fail(`manifest.version ${manifest.version} != package.json ${pkg.version}`);
}
if (manifest.license !== pkg.license) fail("manifest.license mismatch");
const perms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
const scopes = perms.map((p) => p.scope).sort();
if (JSON.stringify(scopes) !== JSON.stringify(["filesystem-read", "plugin-data-write"])) {
  fail(`permissions must be exactly filesystem-read + plugin-data-write, got ${scopes.join(",")}`);
}
for (const perm of perms) {
  if (typeof perm.name !== "string" || !perm.name.startsWith("anic-wiki.")) {
    fail(`permission name must start with anic-wiki.: ${String(perm.name)}`);
  }
  if (typeof perm.reason !== "string" || !perm.reason.includes("anic-wiki")) {
    fail(`permission ${perm.name} reason must contain anic-wiki`);
  }
  if (perm.scope === "plugin-data-write" && !perm.reason.includes("$DSH_HOME/anic-wiki")) {
    fail("plugin-data-write reason must restrict writes to $DSH_HOME/anic-wiki");
  }
}
const raw = JSON.stringify(manifest);
for (const forbidden of ["network", "credential", "subprocess"]) {
  if (scopes.includes(forbidden)) fail(`forbidden scope ${forbidden}`);
  if (new RegExp(`"scope"\\s*:\\s*"${forbidden}`).test(raw)) fail(`forbidden scope ${forbidden}`);
}
if (manifest.facets?.host?.entry !== "dist/host.js") fail("facets.host.entry must be dist/host.js");
if (manifest.facets?.client?.entry !== "dist/client.js")
  fail("facets.client.entry must dist/client.js");
const namespaceTools = manifest.contributes?.["x-tool-namespaces"]?.[0]?.tools;
const componentTools = manifest.contributes?.["x-components"]?.[0]?.tools;
if (
  !Array.isArray(namespaceTools) ||
  namespaceTools.length !== 12 ||
  !namespaceTools.includes("storage") ||
  !namespaceTools.includes("proposal")
) {
  fail("x-tool-namespaces.tools must list 12 tools including storage and proposal");
}
if (
  !Array.isArray(componentTools) ||
  componentTools.length !== 12 ||
  !componentTools.includes("awiki_storage") ||
  !componentTools.includes("awiki_proposal")
) {
  fail("x-components.tools must list 12 tools including awiki_storage and awiki_proposal");
}
ok(`manifest ${manifest.id}@${manifest.version}, permissions: ${scopes.join(", ")}`);
finish("validate-manifest");
