/** 18 道门禁编排：node scripts/verify.mjs [--fast]；--fast 跳过 coverage 与较慢测试。 */
import { run } from "./lib.mjs";

const fast = process.argv.includes("--fast");
const gates = [
  {
    id: "build",
    cmd: ["scripts/build.mjs"],
    also: ["scripts/check-build.mjs", "scripts/check-dist-sync.mjs"],
  },
  { id: "check", bin: true, args: ["exec", "vp", "check"] },
  { id: "rebuild-index", cmd: ["scripts/rebuild-index.mjs"] },
  { id: "coverage", cmd: ["scripts/coverage.mjs"], skipFast: true },
  { id: "selfcheck", cmd: ["scripts/selfcheck.mjs"] },
  { id: "lint-kb", cmd: ["scripts/lint-kb.mjs"] },
  { id: "validate-manifest", cmd: ["scripts/validate-manifest.mjs"] },
  { id: "sync-version", cmd: ["scripts/sync-version.mjs", "--check"] },
  { id: "check-docs", cmd: ["scripts/check-docs.mjs"] },
  { id: "check-trace", cmd: ["scripts/check-trace.mjs"] },
  { id: "check-boundaries", cmd: ["scripts/check-boundaries.mjs"] },
  { id: "check-size", cmd: ["scripts/check-size.mjs"] },
  { id: "check-install", cmd: ["scripts/check-install.mjs"] },
  { id: "check-secrets", cmd: ["scripts/check-secrets.mjs"] },
  { id: "verify-eol", cmd: ["scripts/verify-eol.mjs"] },
  { id: "test", cmd: ["scripts/run-tests.mjs"], skipFast: false },
  { id: "smoke", cmd: ["scripts/smoke.mjs"] },
  { id: "measure-schemas", cmd: ["scripts/measure-schemas.mjs"] },
];

let failed = 0;
const results = [];
for (const gate of gates) {
  if (fast && gate.skipFast) {
    results.push([gate.id, "skipped(--fast)"]);
    continue;
  }
  console.log(`\n=== [verify] ${gate.id} ===`);
  let status = gate.cmd ? run(process.execPath, gate.cmd) : run("pnpm", gate.args);
  if (status === 0 && gate.also) {
    for (const extra of gate.also) {
      status = run(process.execPath, [extra]);
      if (status !== 0) break;
    }
  }
  if (status === 0) {
    results.push([gate.id, "pass"]);
  } else {
    failed += 1;
    results.push([gate.id, `FAIL(${status})`]);
  }
}
console.log("\n=== verify summary ===");
for (const [id, res] of results) console.log(`${res.padEnd(16)} ${id}`);
if (failed > 0) {
  console.error(`verify: ${failed} gate(s) failed`);
  process.exit(1);
}
console.log(
  `verify: all ${results.filter((r) => r[1] === "pass").length} executed gates passed${fast ? " (fast)" : ""}`,
);
