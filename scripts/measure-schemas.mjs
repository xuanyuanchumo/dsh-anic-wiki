/** 工具 schema / 技能描述 / 提示段 token 预算门禁（按 UTF-8 字节/4 估算，保守口径）。 */
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadHost, makeFakeCtx } from "./harness.mjs";
import { fail, finish, frontmatter, ok, read } from "./lib.mjs";
import { numericConstant } from "./constants.mjs";

// 预算单一真相源 = src/contracts/constants.ts（禁止在此另写一份）。
const TOOL_BUDGET = numericConstant("TOOL_SCHEMA_BUDGET_TOKENS");
const SKILL_BUDGET = 250;
const PROMPT_BUDGET = 400;
const estTokens = (text) => Math.ceil(Buffer.byteLength(text, "utf8") / 4);

const skill = read("skills/anic-wiki.md");
const fm = frontmatter(skill);
const descTokens = estTokens(fm?.description ?? "");
if (!fm?.name) fail("skills/anic-wiki.md missing frontmatter name");
if (descTokens > SKILL_BUDGET) fail(`skill description ${descTokens} tokens > ${SKILL_BUDGET}`);
const bodyTokens = estTokens(skill.slice(skill.indexOf("\n---\n") + 5));
ok(`skill description ${descTokens} tokens (body ${bodyTokens}, budget ${SKILL_BUDGET})`);

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), "anic-wiki-measure-"));
const savedEnv = { ANIC_WIKI_HOME: process.env.ANIC_WIKI_HOME, DSH_HOME: process.env.DSH_HOME };
process.env.ANIC_WIKI_HOME = path.join(tmp, "home");
process.env.DSH_HOME = path.join(tmp, "dsh");
let handle;
try {
  const mod = await loadHost();
  const { ctx, state } = makeFakeCtx();
  handle = await mod.apply(ctx, { observability: { enabled: false } });
  const rows = [];
  let maxTool = 0;
  for (const [name, tool] of state.tools) {
    const schemaText = JSON.stringify({
      description: tool.description,
      parameters: tool.parameters,
    });
    const tokens = estTokens(schemaText);
    maxTool = Math.max(maxTool, tokens);
    rows.push({ name, tokens });
    if (tokens > TOOL_BUDGET) fail(`${name} schema ${tokens} tokens > ${TOOL_BUDGET}`);
  }
  rows.sort((a, b) => b.tokens - a.tokens);
  for (const row of rows) console.log(`  ${row.name}: ${row.tokens} tokens`);
  ok(`max tool schema ${maxTool} tokens (budget ${TOOL_BUDGET}, ${rows.length} tools)`);

  const prompt = typeof state.systemPromptText === "function" ? state.systemPromptText() : "";
  const promptTokens = estTokens(prompt);
  if (promptTokens > PROMPT_BUDGET)
    fail(`system prompt section ${promptTokens} tokens > ${PROMPT_BUDGET}`);
  ok(`system prompt snapshot ${promptTokens} tokens (budget ${PROMPT_BUDGET})`);
} catch (err) {
  fail(`measure-schemas threw: ${String(err)}`);
} finally {
  if (typeof handle === "function") await handle().catch(() => undefined);
  if (savedEnv.ANIC_WIKI_HOME === undefined) delete process.env.ANIC_WIKI_HOME;
  else process.env.ANIC_WIKI_HOME = savedEnv.ANIC_WIKI_HOME;
  if (savedEnv.DSH_HOME === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = savedEnv.DSH_HOME;
  await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
}
finish("measure-schemas");
