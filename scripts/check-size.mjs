/** 文件规模门禁：src/**、scripts/** ≤350 行；tests/** ≤500 行。 */
import { fail, finish, ok, read, rel, walk } from "./lib.mjs";

const rules = [
  { dir: "src", max: 350 },
  { dir: "scripts", max: 350 },
  { dir: "tests", max: 500 },
];
let checked = 0;
for (const { dir, max } of rules) {
  const files = walk(dir, (f) => /\.(ts|tsx|mjs|js|css)$/.test(f));
  for (const file of files) {
    const lines = read(rel(file)).replace(/\r\n/g, "\n").split("\n");
    const count = lines[lines.length - 1] === "" ? lines.length - 1 : lines.length;
    checked += 1;
    if (count > max) fail(`${rel(file)}: ${count} lines > ${max}`);
  }
}
ok(`checked ${checked} source/script/test files against line limits`);
finish("check-size");
