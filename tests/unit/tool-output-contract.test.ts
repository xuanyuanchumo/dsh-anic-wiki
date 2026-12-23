/**
 * 工具输出与 schema 契约测试（对齐真实 DSH 0.3 注册器要求）。
 * 覆盖：所有 awiki_* 工具声明 output.render、参数 schema 仅用受支持 JSON Schema 子集、投影文本与修复建议。
 */
import { describe, expect, it } from "vite-plus/test";
import { buildTools } from "../../src/tools";
import { OUTPUT_SCHEMA, makeTool, renderToolOutput, type ToolRuntime } from "../../src/tools/types";
import { failEnvelope, okEnvelope } from "../../src/contracts/errors";

const SUPPORTED_KEYWORDS = new Set([
  "type",
  "oneOf",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "description",
  "title",
  "default",
  "examples",
]);
const SCALAR_TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);

function collectSchemaViolations(schema: unknown, path: string, out: string[]): void {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    out.push(`${path}: schema must be object`);
    return;
  }
  const node = schema as Record<string, unknown>;
  for (const key of Object.keys(node)) {
    if (!SUPPORTED_KEYWORDS.has(key)) out.push(`${path}: unsupported keyword ${key}`);
  }
  const hasType = typeof node.type === "string";
  const hasOneOf = Array.isArray(node.oneOf);
  if (hasType && hasOneOf) out.push(`${path}: cannot declare both type and oneOf`);
  if (!hasType && !hasOneOf) out.push(`${path}: must declare type or oneOf`);
  if (hasType && !SCALAR_TYPES.has(node.type as string)) {
    out.push(`${path}: type must be a single supported type string`);
  }
  if (hasOneOf) {
    if ((node.oneOf as unknown[]).length < 2)
      out.push(`${path}: oneOf needs at least two branches`);
    (node.oneOf as unknown[]).forEach((branch, i) =>
      collectSchemaViolations(branch, `${path}.oneOf[${i}]`, out),
    );
  }
  if (node.properties && typeof node.properties === "object") {
    for (const [key, sub] of Object.entries(node.properties as Record<string, unknown>)) {
      collectSchemaViolations(sub, `${path}.properties.${key}`, out);
    }
  }
  if (node.items) collectSchemaViolations(node.items, `${path}.items`, out);
  if (Array.isArray(node.required)) {
    const declared = new Set(
      node.properties && typeof node.properties === "object"
        ? Object.keys(node.properties as Record<string, unknown>)
        : [],
    );
    for (const key of node.required) {
      if (typeof key !== "string" || !declared.has(key)) out.push(`${path}: invalid required key`);
    }
  }
}

describe("tool output contract", () => {
  it("declares output.render and DSH-supported schemas for all awiki tools", () => {
    const tools = buildTools({} as ToolRuntime);
    expect(tools.length).toBe(11);
    for (const tool of tools) {
      expect(tool.name.startsWith("awiki_")).toBe(true);
      expect(typeof tool.output.render).toBe("function");
      const violations: string[] = [];
      collectSchemaViolations(tool.parameters, `${tool.name}.parameters`, violations);
      collectSchemaViolations(tool.output.schema, `${tool.name}.output`, violations);
      expect(violations).toEqual([]);
    }
  });

  it("every envelope carries the five required keys against OUTPUT_SCHEMA", () => {
    // 宿主对每个成功 canonical value 强校验 output.schema；缺键即被宿主判 schema 失败，
    // 模型侧看到的是宿主 schema 错而非插件信封。故断言五键恒定存在。
    const required = OUTPUT_SCHEMA.required as string[];
    expect(required.sort()).toEqual(["code", "degraded", "fix", "ok", "text"]);
    const samples = [
      okEnvelope("ok", {}),
      okEnvelope("ok", { items: [] }, true),
      failEnvelope("AW_BAD_REQUEST", "坏", "改"),
      failEnvelope("AW_DEGRADED", "降级", "重试", { extra: 1 }, true),
    ];
    for (const env of samples) {
      for (const key of required) {
        expect(Object.hasOwn(env, key)).toBe(true);
      }
      expect(env.code === null || typeof env.code === "string").toBe(true);
      expect(env.fix === null || typeof env.fix === "string").toBe(true);
      expect(typeof env.ok).toBe("boolean");
      expect(typeof env.text).toBe("string");
      expect(typeof env.degraded).toBe("boolean");
    }
  });

  it("renders compact text and appends fix advice for failure envelopes", () => {
    const ok = okEnvelope("找到 1 条证据", { items: [{ docId: "d1" }] });
    expect(renderToolOutput({}, ok)).toEqual([{ type: "text", text: "找到 1 条证据" }]);
    const failed = failEnvelope("AW_BAD_REQUEST", "query 不能为空", "提供非空字符串 query");
    expect(renderToolOutput({}, failed)).toEqual([
      { type: "text", text: "query 不能为空\n修复建议：提供非空字符串 query" },
    ]);
    const withFixInText = failEnvelope(
      "AW_BAD_REQUEST",
      "错误：提供非空字符串 query",
      "提供非空字符串 query",
    );
    expect(renderToolOutput({}, withFixInText)[0]!.text).toBe("错误：提供非空字符串 query");
    expect(renderToolOutput({}, {})[0]!.text).toBe("{}");
    const custom = makeTool("awiki_demo", "demo", OUTPUT_SCHEMA, async () => ok);
    expect(renderToolOutput({}, { text: "" })[0]!.type).toBe("text");
    expect(custom.output.render).toBe(renderToolOutput);
  });
});
