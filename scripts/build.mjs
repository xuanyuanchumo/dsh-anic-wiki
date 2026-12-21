/** 顺序构建 Host（vp pack）与 Client（vp build），先清空 dist/ 防止产物混杂。 */
import fs from "node:fs";
import path from "node:path";
import { root, run } from "./lib.mjs";

const dist = path.join(root, "dist");
fs.rmSync(dist, { recursive: true, force: true });

const packStatus = run("pnpm", ["exec", "vp", "pack"]);
if (packStatus !== 0) process.exit(packStatus);

const clientStatus = run("pnpm", ["exec", "vp", "build"]);
if (clientStatus !== 0) process.exit(clientStatus);

const starterStatus = run(process.execPath, ["scripts/pack-starter.mjs", "--check"]);
if (starterStatus !== 0) process.exit(starterStatus);

for (const file of ["host.js", "host.d.ts", "client.js"]) {
  const full = path.join(dist, file);
  if (!fs.existsSync(full)) {
    console.error(`build: missing dist/${file}`);
    process.exit(1);
  }
  console.log(`built dist/${file} (${fs.statSync(full).size} bytes)`);
}
