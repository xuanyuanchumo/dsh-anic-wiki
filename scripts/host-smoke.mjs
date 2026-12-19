/**
 * S5 沙箱宿主探测辅助：检查 Node 版本 / 构建产物 / dsh CLI 是否满足手工沙箱前置。
 * 只做只读探测与打印步骤，不创建 profile、不改 DSH_HOME；证据仍写入 docs/05-测试/宿主冒烟记录.md。
 */
import { spawnSync } from "node:child_process";
import { exists, readJson } from "./lib.mjs";

const strict = process.argv.includes("--strict");
const MIN_NODE = [24, 22, 3];

function parse(v) {
  return v
    .replace(/^v/, "")
    .split("-")[0]
    .split(".")
    .map((n) => Number.parseInt(n, 10) || 0);
}

function gte(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

const node = parse(process.versions.node);
const nodeOk = gte(node, MIN_NODE);
const pkg = readJson("package.json");
const artifacts = [
  "dist/host.js",
  "dist/host.d.ts",
  "dist/client.js",
  "dsh-plugin.json",
  "cordis.patch.yml",
];
const missing = artifacts.filter((f) => !exists(f));
const dsh = spawnSync("dsh", ["--version"], { encoding: "utf8", shell: true });
const dshOk = dsh.status === 0;
const dshVersion = (dsh.stdout || dsh.stderr || "").trim().split("\n")[0] || "not found";

console.log("=== host-smoke prerequisites ===");
console.log(`package: ${pkg.name}@${pkg.version}`);
console.log(
  `node: ${process.version} (required >=${MIN_NODE.join(".")}) => ${nodeOk ? "ok" : "UNMET"}`,
);
console.log(
  `dsh cli: ${dshVersion} => ${dshOk ? "ok" : "UNMET (dsh CLI / Node 24 sandbox unavailable)"}`,
);
console.log(`dist/metadata: ${missing.length === 0 ? "ok" : `missing ${missing.join(", ")}`}`);
console.log("S5 evidence: docs/05-测试/宿主冒烟记录.md");

if (!dshOk || missing.length > 0) {
  console.log("\n沙箱前置未满足：按文档手工验证（需可执行的 dsh CLI 与完整构建产物）：");
  console.log("  pnpm run build && node scripts/check-build.mjs");
  console.log('  $env:DSH_HOME = Join-Path $env:TEMP "dsh-sb-anic-wiki"');
  console.log('  $env:ANIC_WIKI_HOME = Join-Path $env:DSH_HOME "anic-home"');
  console.log(
    "  dsh plugin --profile sb-anic-wiki add link:D:\\Projects\\TraeProjects\\dsh-anic-wiki",
  );
  console.log("  dsh --profile sb-anic-wiki --dump-config");
  console.log("  dsh --profile sb-anic-wiki --port 0 --no-open");
  console.log(
    '  dsh --profile sb-anic-wiki "列出你当前可用的工具，并调用 awiki_status 做一次最小调用"',
  );
  console.log("  dsh plugin --profile sb-anic-wiki remove dsh-anic-wiki");
  if (strict) process.exit(1);
  process.exit(0);
}

if (!nodeOk) {
  console.log(
    `\n提示：当前 Node ${process.version} 低于 engines.node 声明（>=${MIN_NODE.join(".")}）；仍可尝试隔离沙箱 S5-1 安装/--dump-config 与 S5-2 启动观察，但须在记录中如实注明版本，headless 模型调用仍需模型 Key。`,
  );
  if (strict) process.exit(1);
} else {
  console.log(
    "\n前置条件满足：可执行 docs/04-开发/01-开发指南.md §7 的隔离沙箱 S5 并回填宿主冒烟记录。",
  );
}
process.exit(0);
