/** 调用 Vitest（vp test --run），供 verify 门禁使用。 */
import { run } from "./lib.mjs";

const status = run("pnpm", ["exec", "vp", "test", "--run"]);
if (status !== 0) {
  console.error("test: failed");
  process.exit(status);
}
console.log("test: passed");
