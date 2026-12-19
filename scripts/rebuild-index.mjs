/** 固定 fixture 重建索引哈希一致性：两次独立扫描结果必须一致（不依赖 TS 运行时）。 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { abs, fail, finish, ok, read, rel, walk } from "./lib.mjs";

function rebuild() {
  const files = walk("fixtures", (f) => /\.(md|txt|json|ya?ml)$/.test(f)).sort((a, b) =>
    a.localeCompare(b),
  );
  const entries = files.map((file) => {
    const text = read(rel(file)).replace(/\r\n/g, "\n");
    const digest = crypto.createHash("sha256").update(text, "utf8").digest("hex");
    return `${rel(file)}:${digest}`;
  });
  const bundle = crypto.createHash("sha256").update(entries.join("\n"), "utf8").digest("hex");
  return { bundle, count: entries.length, entries };
}

const first = rebuild();
const second = rebuild();
if (first.count < 3) fail(`fixture set too small: ${first.count}`);
if (first.bundle !== second.bundle) fail("index hash drift between rebuilds");
if (first.entries.join("\n") !== second.entries.join("\n")) fail("entry digest drift");
const cacheDir = abs(".anic-wiki");
const baseline = path.join(cacheDir, "index-baseline.json");
try {
  fs.mkdirSync(cacheDir, { recursive: true });
  if (fs.existsSync(baseline)) {
    const prev = JSON.parse(fs.readFileSync(baseline, "utf8"));
    if (prev.bundle && prev.bundle !== first.bundle) {
      fail(`fixture index baseline changed: ${prev.bundle} -> ${first.bundle}`);
    }
  }
  fs.writeFileSync(
    baseline,
    `${JSON.stringify({ bundle: first.bundle, count: first.count }, null, 2)}\n`,
  );
} catch (err) {
  fail(`baseline write failed: ${String(err)}`);
}
ok(`rebuild-index deterministic hash=${first.bundle.slice(0, 16)}… (${first.count} fixture files)`);
finish("rebuild-index");
