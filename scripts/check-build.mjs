/** 校验构建产物：存在性、Host 导出无默认、Client loader/外部依赖/体积/无 sourcemap/CSS 作用域。 */
import fs from "node:fs";
import zlib from "node:zlib";
import { abs, exists, fail, finish, ok, read } from "./lib.mjs";
import { numericConstant } from "./constants.mjs";

// 体积预算单一真相源 = src/contracts/constants.ts（禁止在此另写一份，历史上曾双源漂移）。
// 变更预算必须同时更新 constants.ts 与文档，并说明原因（PERF-05）。
const MAX_CLIENT = numericConstant("CLIENT_BUNDLE_MAX_BYTES");
const MAX_CLIENT_GZIP = numericConstant("CLIENT_BUNDLE_MAX_GZIP_BYTES");
const WARN_RATIO = numericConstant("CLIENT_BUNDLE_WARN_RATIO");
const required = ["dist/host.js", "dist/host.d.ts", "dist/client.js"];
for (const file of required) {
  if (!exists(file)) fail(`missing ${file}`);
}
if (process.exitCode) finish("check-build");

const host = read("dist/host.js");
if (/\bexport\s+default\b/.test(host)) fail("dist/host.js contains export default");
if (!/export\s*\{[^}]*\bname\b[^}]*\}/.test(host)) fail("dist/host.js missing named export name");
for (const name of ["apply", "inject", "Config"]) {
  if (!new RegExp(`export\\s*\\{[^}]*\\b${name}\\b`).test(host)) {
    fail(`dist/host.js missing named export ${name}`);
  }
}
const surface = host.match(/export\s*\{([^}]*)\}\s*;?\s*$/);
const exported = surface
  ? surface[1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .sort()
  : [];
const expectedSurface = ["Config", "apply", "inject", "name"];
if (JSON.stringify(exported) !== JSON.stringify(expectedSurface)) {
  fail(
    `dist/host.js exports must be exactly ${expectedSurface.join(", ")}; got [${exported.join(", ")}]`,
  );
}
if (host.replace(/export\s*\{[^}]*\}\s*;?\s*$/, "").match(/^\s*export\s/m)) {
  fail("dist/host.js contains extra export statement");
}
if (!host.includes("dsh-anic-wiki")) fail("dist/host.js missing plugin name");
for (const tool of ["awiki_search", "awiki_read", "awiki_compile", "awiki_status"]) {
  if (!host.includes(tool)) fail(`dist/host.js missing tool ${tool}`);
}
ok("host exports & markers");

const client = read("dist/client.js");
if (!client.includes("__ModuleLoader__")) fail("dist/client.js missing __ModuleLoader__ wrapper");
if (!client.includes("dsh-anic-wiki")) fail("dist/client.js missing plugin id");
if (!/exports\.apply\b/.test(client) || !/exports\.inject\b/.test(client)) {
  fail("dist/client.js missing Cordis exports apply/inject");
}
if (!client.includes("conversation.view"))
  fail("dist/client.js missing conversation.view slot registration");
if (!client.includes("sidebar.panellist"))
  fail("dist/client.js missing sidebar.panellist slot registration");
if (!/([`"'])main\1/.test(client)) fail("dist/client.js missing main panel slot registration");
if (!client.includes("activate") || !client.includes("deactivate")) {
  fail("dist/client.js missing legacy activate/deactivate");
}
if (!/require\(["']react["']\)/.test(client))
  fail("dist/client.js must require host react externally");
if (!/require\(["']react\/jsx-runtime["']\)/.test(client)) {
  fail("dist/client.js must require host react/jsx-runtime externally");
}
if (/require\(["']react-dom/.test(client)) fail("dist/client.js must not require react-dom");
if (/require\(["']node:/.test(client)) fail("dist/client.js must not require node:*");
if (/createElement|ReactDOM/.test(client) && !/require\(["']react/.test(client)) {
  fail("dist/client.js appears to inline React");
}
if (!client.includes("data-anic-wiki-style")) fail("dist/client.js missing scoped style injection");
if (!client.includes("[data-anic-wiki]")) fail("dist/client.js CSS not scoped to [data-anic-wiki]");
if (!/\[data-anic-wiki\]\s*\{\s*display\s*:\s*contents\s*;?\s*\}/.test(client)) {
  fail("dist/client.js missing [data-anic-wiki]{display:contents} scope root rule");
}
if (client.includes("sourceMappingURL")) fail("dist/client.js contains inline sourcemap reference");
const size = fs.statSync(abs("dist/client.js")).size;
const gzipSize = zlib.gzipSync(Buffer.from(client, "utf8")).length;
const rawRatio = size / MAX_CLIENT;
const gzipRatio = gzipSize / MAX_CLIENT_GZIP;
if (size > MAX_CLIENT) fail(`dist/client.js ${size} > ${MAX_CLIENT} bytes`);
else ok(`client bundle ${size} bytes (limit ${MAX_CLIENT}, ${(rawRatio * 100).toFixed(1)}%)`);
if (gzipSize > MAX_CLIENT_GZIP) fail(`dist/client.js gzip ${gzipSize} > ${MAX_CLIENT_GZIP} bytes`);
else
  ok(`client gzip ${gzipSize} bytes (limit ${MAX_CLIENT_GZIP}, ${(gzipRatio * 100).toFixed(1)}%)`);
// 余量预警：不失败，但把"预算快被吃光"变成显式信号，避免下次又靠人发现。
if (rawRatio > WARN_RATIO || gzipRatio > WARN_RATIO) {
  console.warn(
    `warn client bundle is close to budget: raw ${(rawRatio * 100).toFixed(1)}%, gzip ${(gzipRatio * 100).toFixed(1)}% (warn at ${(WARN_RATIO * 100).toFixed(0)}%); ` +
      `review recent UI additions or raise the budget in src/contracts/constants.ts with a documented reason`,
  );
}

for (const map of ["dist/host.js.map", "dist/host.d.ts.map", "dist/client.js.map"]) {
  if (exists(map)) fail(`unexpected sourcemap ${map}`);
}
const distFiles = fs.readdirSync(abs("dist")).sort();
const allowed = new Set(["host.js", "host.d.ts", "client.js"]);
for (const f of distFiles) {
  if (!allowed.has(f)) fail(`unexpected dist file ${f}`);
}
ok(`dist files: ${distFiles.join(", ")}`);
finish("check-build");
