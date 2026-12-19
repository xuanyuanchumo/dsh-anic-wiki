/** 校验预构建 dist 已纳入 Git 且与刚构建结果一致：GitHub 安装依赖它跳过 pnpm allowBuilds。 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { exists, fail, finish, ok, root } from "./lib.mjs";

const required = ["dist/host.js", "dist/host.d.ts", "dist/client.js"];
for (const file of required) {
  if (!exists(file)) fail(`missing built artifact ${file}`);
}
if (!fs.existsSync(path.join(root, ".git"))) {
  ok("not a git checkout: skip tracked dist sync (tarball/npm artifact only)");
  finish("check-dist-sync");
}

function git(args) {
  const res = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (res.error) {
    fail(`git ${args.join(" ")} failed to start: ${res.error.message}`);
    return "";
  }
  if (res.status !== 0) {
    fail(`git ${args.join(" ")} failed: ${(res.stderr || "").trim()}`);
    return "";
  }
  return res.stdout || "";
}

const tracked = git(["ls-files", "--", "dist"]).split(/\r?\n/).filter(Boolean).sort();
if (!process.exitCode) {
  for (const file of required) {
    if (!tracked.includes(file)) {
      fail(
        `${file} is not tracked in git; commit prebuilt dist/ so GitHub installs skip pnpm allowBuilds`,
      );
    }
  }
  const expected = [...required].sort().join(",");
  if (tracked.join(",") !== expected) {
    fail(`tracked dist files mismatch: expected ${expected}, got ${tracked.join(",") || "(none)"}`);
  }
}

const unstaged = git(["diff", "--name-only", "--", "dist"]).split(/\r?\n/).filter(Boolean);
if (!process.exitCode && unstaged.length > 0) {
  fail(
    `built dist/ differs from staged/committed artifacts (${unstaged.join(", ")}); run pnpm run build and git add dist/`,
  );
}
if (!process.exitCode) ok(`tracked dist in sync (${required.join(", ")})`);
finish("check-dist-sync");
