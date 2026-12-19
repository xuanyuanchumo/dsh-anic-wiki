/** 追溯校验：SRS 中所有 FR 编号在追溯矩阵落点存在；研究/测试计划的质量属性 ID 引用对齐。 */
import { fail, finish, ok, read } from "./lib.mjs";

const srs = read("docs/01-需求/01-需求规格说明.md");
const trace = read("docs/01-研究/04-追溯矩阵与路线图.md");
const plan = read("docs/05-测试/01-测试计划与用例矩阵.md");
const accepted = read("docs/01-需求/02-验收用例与场景.md");
const sources = { SRS: srs, 验收用例: accepted, 测试计划: plan, 追溯矩阵: trace };

const frIds = [...new Set(srs.match(/\bFR-\d{2}\b/g) ?? [])].sort();
if (frIds.length === 0) fail("SRS has no FR IDs");
for (const id of frIds) {
  if (!trace.includes(id)) fail(`trace matrix missing ${id}`);
  const landed = accepted.includes(id) || plan.includes(id) || trace.includes(id);
  if (!landed) fail(`${id} has no acceptance/test/trace landing`);
}
ok(
  `FR IDs present in SRS and trace matrix: ${frIds[0]}..${frIds[frIds.length - 1]} (${frIds.length})`,
);

const prefixes = ["OBS", "EXT", "MNT", "RD", "REL", "PERF", "SEC", "COMPAT", "UP"];
const idRe = new RegExp(`\\b(?:${prefixes.join("|")})-\\d{2}\\b`, "g");
for (const [name, text] of Object.entries(sources)) {
  const ids = new Set(text.match(idRe) ?? []);
  if (ids.size === 0) fail(`${name} has no quality-attribute IDs`);
  else ok(`${name}: ${ids.size} quality IDs`);
}
const research = [
  read("docs/01-研究/01-质量属性研究.md"),
  read("docs/01-研究/02-参考对标与宿主契约.md"),
  trace,
].join("\n");
const researchIds = new Set(research.match(idRe) ?? []);
let missingInPlan = 0;
for (const id of researchIds) {
  if (!plan.includes(id)) {
    fail(`quality ID ${id} from research/trace not referenced in test plan`);
    missingInPlan += 1;
  }
}
if (missingInPlan === 0) ok("all research quality IDs referenced in test plan");
finish("check-trace");
