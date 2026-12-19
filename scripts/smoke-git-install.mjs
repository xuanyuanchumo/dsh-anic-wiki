/** 回归 Git 安装路径：临时消费者无 allowBuilds 执行 pnpm add git+file://<repo>#<HEAD>，断言跳过构建并带预构建 dist。 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { fail, finish, ok, readJson, root } from "./lib.mjs";

if (!fs.existsSync(path.join(root, ".git"))) {
  ok("not a git checkout: skip git install smoke");
  finish("smoke-git-install");
}

const pkg = readJson("package.json");
const head = (() => {
  const res = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
  if (res.status !== 0) fail(`git rev-parse HEAD failed: ${(res.stderr || "").trim()}`);
  return (res.stdout || "").trim();
})();
if (process.exitCode) finish("smoke-git-install");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "anic-git-install-"));
const isWin = process.platform === "win32";
try {
  fs.writeFileSync(
    path.join(tmp, "package.json"),
    `${JSON.stringify({ name: "anic-git-install-probe", private: true }, null, 2)}\n`,
  );
  fs.writeFileSync(
    path.join(tmp, "pnpm-workspace.yaml"),
    "packages:\n  - .\n\nnodeLinker: hoisted\n",
  );
  const spec = `git+${pathToFileURL(root).href}#${head}`;
  const res = spawnSync("pnpm", ["add", spec], {
    cwd: tmp,
    encoding: "utf8",
    shell: isWin,
    env: { ...process.env, npm_config_manage_package_manager_versions: "false" },
  });
  const output = `${res.stdout || ""}\n${res.stderr || ""}`;
  if (res.status !== 0) {
    const tail = output.trim().split(/\r?\n/).slice(-25).join("\n");
    fail(`pnpm add ${spec} failed (exit ${res.status}):\n${tail}`);
  } else if (/\bprepack[:$]/.test(output)) {
    fail("git install executed prepack; prebuilt main entry was not found in the commit");
  } else {
    const installed = path.join(tmp, "node_modules", pkg.name);
    for (const rel of [
      "package.json",
      "dist/host.js",
      "dist/host.d.ts",
      "dist/client.js",
      "cordis.patch.yml",
      "dsh-plugin.json",
      "skills/anic-wiki.md",
    ]) {
      if (!fs.existsSync(path.join(installed, rel))) fail(`installed package missing ${rel}`);
    }
    for (const forbidden of ["src", "tests", "scripts", "docs", "node_modules"]) {
      if (fs.existsSync(path.join(installed, forbidden))) {
        fail(`installed package unexpectedly contains ${forbidden}/`);
      }
    }
    const installedPkg = JSON.parse(fs.readFileSync(path.join(installed, "package.json"), "utf8"));
    if (installedPkg.version !== pkg.version) {
      fail(`installed version ${installedPkg.version} != ${pkg.version}`);
    }
    const workspace = fs.readFileSync(path.join(tmp, "pnpm-workspace.yaml"), "utf8");
    if (workspace.includes("allowBuilds")) fail("probe workspace unexpectedly gained allowBuilds");
    if (!process.exitCode) {
      ok(`git-hosted install @${head.slice(0, 7)} skipped build scripts and shipped prebuilt dist`);
    }
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
finish("smoke-git-install");
