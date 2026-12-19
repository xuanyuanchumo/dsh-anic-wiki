/** 从构建产物导入 Host：命名导出齐全、无默认导出、Config 可加载。 */
import { pathToFileURL } from "node:url";
import { abs, fail, finish, ok, read } from "./lib.mjs";

const text = read("dist/host.js");
if (/\bexport\s+default\b/.test(text)) fail("dist/host.js must not export default");

const mod = await import(pathToFileURL(abs("dist/host.js")).href);
if ("default" in mod) fail("module namespace unexpectedly has default export");
for (const name of ["name", "apply", "inject", "Config", "getRuntime"]) {
  if (!(name in mod)) fail(`missing export ${name}`);
}
if (mod.name !== "dsh-anic-wiki") fail(`name must be dsh-anic-wiki, got ${String(mod.name)}`);
if (typeof mod.apply !== "function") fail("apply must be a function");
if (!Array.isArray(mod.inject) || !mod.inject.includes("tools")) {
  fail("inject must be an array containing tools");
}
if (mod.Config === undefined || mod.Config === null) fail("Config export missing");
if (typeof mod.Config === "object" && Object.keys(mod.Config).length === 0) {
  fail("Config schema is empty (schemastery degraded?)");
}
ok("host exports: name/apply/inject/Config/getRuntime; no default");
finish("selfcheck");
