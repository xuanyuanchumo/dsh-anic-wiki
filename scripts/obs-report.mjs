/** 观测报表：读取 ANIC_WIKI_HOME/observability 下的 stats.json 与 events-*.jsonl，输出摘要。 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dshHome = process.env.DSH_HOME || path.join(os.homedir(), ".dsh");
const home = process.env.ANIC_WIKI_HOME || path.join(dshHome, "anic-wiki");
const obsDir = path.join(home, "observability");
const statsFile = path.join(obsDir, "stats.json");
const clear = process.argv.includes("--clear");

if (!fs.existsSync(statsFile)) {
  console.log(`obs-report: no observability data at ${obsDir}`);
  process.exit(0);
}
const stats = JSON.parse(fs.readFileSync(statsFile, "utf8"));
console.log(`observability dir: ${obsDir}`);
console.log(
  `updated: ${stats.updated ?? "unknown"}  retention: ${stats.retentionDays ?? "unknown"}d`,
);
const buckets = stats.daily && typeof stats.daily === "object" ? Object.entries(stats.daily) : [];
if (buckets.length === 0) console.log("no daily buckets");
for (const [day, b] of buckets.sort((a, b) => String(a[0]).localeCompare(String(b[0])))) {
  console.log(
    `  ${day}: events=${b.counts?.total ?? b.total ?? 0} recalls=${b.recallCount ?? 0} injected=${b.injectCount ?? 0} tokens=${b.tokensTotal ?? 0} latencyMs=${b.latencyMsTotal ?? 0} dropped=${b.droppedTotal ?? 0} errors=${b.errorCount ?? 0}`,
  );
}
const files = fs.readdirSync(obsDir).filter((f) => f.startsWith("events-") && f.endsWith(".jsonl"));
let lines = 0;
const kinds = {};
for (const f of files) {
  const content = fs.readFileSync(path.join(obsDir, f), "utf8");
  for (const line of content.split("\n")) {
    if (!line.trim()) continue;
    lines += 1;
    try {
      const ev = JSON.parse(line);
      if (ev.kind) kinds[ev.kind] = (kinds[ev.kind] ?? 0) + 1;
    } catch {
      kinds["<invalid>"] = (kinds["<invalid>"] ?? 0) + 1;
    }
  }
}
console.log(`event files: ${files.length}, lines: ${lines}`);
for (const [kind, n] of Object.entries(kinds).sort((a, b) => b[1] - a[1])) {
  console.log(`  ${kind}: ${n}`);
}
if (clear) {
  for (const f of fs.readdirSync(obsDir)) {
    if (f === "stats.json" || (f.startsWith("events-") && f.endsWith(".jsonl"))) {
      fs.rmSync(path.join(obsDir, f), { force: true });
    }
  }
  console.log("obs-report: cleared local observability data");
}
