/** 覆盖率门禁：运行 vp test --run --coverage，阈值由 vite.config.ts 的 coverage.thresholds 断言。 */
import { run } from "./lib.mjs";

const status = run("pnpm", ["exec", "vp", "test", "--run", "--coverage"]);
if (status !== 0) {
  console.error("coverage: failed (thresholds or tests)");
  process.exit(status);
}
console.log("coverage: passed");
