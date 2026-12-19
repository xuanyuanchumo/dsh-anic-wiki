/** 10k chunks 检索/pre-step/read 基准（PERF-01/02/05）：node scripts/bench-recall.mjs [--memory]。 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "./lib.mjs";

const memory = process.argv.includes("--memory");
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-bench-"));
const outFile = path.join(tmp, "bench.json");
const status = run("pnpm", ["exec", "vp", "test", "--run", "tests/bench/recall.test.ts"], {
  env: {
    ...process.env,
    ANIC_BENCH: "1",
    ANIC_BENCH_OUT: outFile,
    ANIC_BENCH_MEMORY: memory ? "1" : "0",
  },
});
try {
  const raw = await fs.readFile(outFile, "utf8").catch(() => undefined);
  if (raw === undefined) {
    console.error("bench-recall: no benchmark metrics produced");
    process.exit(status === 0 ? 1 : status);
  }
  const m = JSON.parse(raw);
  console.log("=== bench-recall summary ===");
  console.log(
    `chunks=${m.chunks} docs=${m.docs} buildMs=${m.buildMs} searchP95=${m.searchP95Ms}ms preStepP95=${m.preStepP95Ms}ms preStepMax=${m.preStepMaxMs}ms shortSearchP95=${m.shortSearchP95Ms}ms readP95=${m.readP95Ms}ms`,
  );
  console.log(
    `rss=${m.rssAfterMB}MB (before ${m.rssBeforeMB}MB) heap=${m.heapUsedAfterMB}MB (growth ${m.heapGrowthMB}MB) node=${m.node} platform=${m.platform}`,
  );
  console.log(
    "thresholds: searchP95<=80ms, preStepP95<=25ms, preStepMax<=40ms, shortSearchP95<=80ms, heapGrowth<=100MB",
  );
  if (memory) console.log("memory mode: heapUsed <= 256MB asserted");
  process.exit(status === 0 ? 0 : (status ?? 1));
} finally {
  await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
}
