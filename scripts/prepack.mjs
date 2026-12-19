/** prepack：只做纯构建与产物/清单校验，不调用 pnpm pack（避免递归）。 */
import { run } from "./lib.mjs";

/** @type {Array<[string, string[]]>} */
const steps = [
  ["build", ["scripts/build.mjs"]],
  ["check-build", ["scripts/check-build.mjs"]],
  ["validate-manifest", ["scripts/validate-manifest.mjs"]],
  ["sync-version", ["scripts/sync-version.mjs", "--check"]],
];
for (const [name, args] of steps) {
  const status = run(process.execPath, args);
  if (status !== 0) {
    console.error(`prepack: ${name} failed`);
    process.exit(status);
  }
}
console.log("prepack: passed");
