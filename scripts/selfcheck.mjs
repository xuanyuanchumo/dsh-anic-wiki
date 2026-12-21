/** 从构建产物导入 Host：命名导出恰为四符号、无默认导出、Config 可加载。 */
import { pathToFileURL } from "node:url";
import { abs, fail, finish, ok, read } from "./lib.mjs";

const text = read("dist/host.js");
if (/\bexport\s+default\b/.test(text)) fail("dist/host.js must not export default");

const mod = await import(pathToFileURL(abs("dist/host.js")).href);
if ("default" in mod) fail("module namespace unexpectedly has default export");
const required = ["name", "apply", "inject", "Config"];
for (const name of required) {
  if (!(name in mod)) fail(`missing export ${name}`);
}
const actual = Object.keys(mod).sort();
const expected = [...required].sort();
if (JSON.stringify(actual) !== JSON.stringify(expected)) {
  fail(`dist/host.js exports must be exactly [${expected.join(", ")}]; got [${actual.join(", ")}]`);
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
ok("host exports exactly: Config/apply/inject/name; no default");
finish("selfcheck");
