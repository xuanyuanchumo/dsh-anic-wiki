/**
 * awiki_compile 工具 JSON Schema 与入参字符串列表解析（≤12 片段/≤20 项/页面 ID 规则与 Host 契约同口径）。
 * 边界：不执行编译、不访问存储/宿主；仅声明 schema 与纯校验辅助。
 * 失败模式：非法列表/超限抛出 AW_BAD_REQUEST DomainError，不静默截断。
 * 质量属性：FR-12、FR-15、MNT-01。
 */
import { objectSchema } from "../contracts/tools";
import { DomainError } from "../contracts/errors";
import { PAGE_TYPES } from "../engines/compiler-validation";

export const COMPILE_PAGE_ID_RE = /^[a-z0-9][a-z0-9-_]{0,63}$/;

export const COMPILE_SCHEMA = objectSchema({
  docId: {
    type: "string",
    description: "证据文档 ID（≤128 字符）；省略 chunkIds 时编译该文档前 12 个片段",
  },
  workspaceBaseline: {
    type: "boolean",
    description:
      "扫描当前工作区（package.json/README.md/AGENTS.md/docs/*.md）生成 workspace_scan 事实基线证据并编译；独立来源，不与 docId/chunkIds/summary 同用",
  },
  chunkIds: {
    type: "array",
    items: { type: "integer" },
    description: "用于生成页面的片段序号（0-based，最多 12 个；须与 docId 同时提供）",
  },
  summary: { type: "string", description: "补充摘要或页面主题（≤4000 字符）；可单独作为来源" },
  sessionReview: {
    type: "boolean",
    description:
      "独立模式：从最近已结束会话（宿主 sessionQuery）确定性生成跨会话复盘经验提案，经审批提交；不能与其它来源/元数据字段同用",
  },
  sessionWindow: {
    type: "integer",
    description:
      "会话复盘窗口：最近 N 个已结束会话（2–20，默认 3）；越界拒绝，仅与 sessionReview:true 同用",
  },
  title: { type: "string", description: "页面标题（≤80 字符）；缺省取摘要首行/证据标题/首条要点" },
  type: {
    type: "string",
    enum: [...PAGE_TYPES],
    description: "页面类型；缺省有证据为 concept，仅摘要为 query",
  },
  aliases: {
    type: "array",
    items: { type: "string" },
    description: "页面别名（最多 20 项，每项 ≤80 字符）",
  },
  tags: {
    type: "array",
    items: { type: "string" },
    description: "页面标签（最多 20 项，每项 ≤80 字符）",
  },
  relatedPageIds: {
    type: "array",
    items: { type: "string" },
    description:
      "显式关联页面 ID（最多 5 项，必须存在于目标知识库且不能是目标页面自身；与同库自动选页合并，k≤5）",
  },
  targetPageId: {
    type: "string",
    description: "目标页面 ID（kebab-case，≤64 字符）；缺省按标题生成并做同库消歧",
  },
  useLlm: { type: "boolean", description: "是否请求宿主 LLM 增强（默认关闭，离线回退模板）" },
  kb: { type: "string", description: "目标知识库 ID（缺省保留现有归属，新页取 defaultWrite）" },
  appliesTo: {
    type: "object",
    description:
      "适用范围：{language?, versionRange?, environment?}，versionRange 为 SemVer 子集（如 >=17 <21）",
    properties: {
      language: { type: "string", description: "语言/运行时（如 java/node/python/react）" },
      versionRange: { type: "string", description: "版本范围（如 >=17 <21、^1.2、17.x）" },
      environment: { type: "string", description: "环境（如 browser/node/docker）" },
    },
  },
  validFrom: {
    type: "string",
    description: "生效起始时点（ISO 日期/时间，可选的 as-of 过滤字段）",
  },
  validUntil: { type: "string", description: "失效时点（ISO 日期/时间，<= 查询时点则不再活跃）" },
  supersededBy: { type: "string", description: "取代当前页面的同库页面 ID（设置该页视为不活跃）" },
});

export function optStringList(
  obj: Record<string, unknown>,
  key: string,
  maxItems: number,
  maxLen: number,
): string[] | undefined {
  const raw = obj[key];
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw) || raw.some((item) => typeof item !== "string")) {
    throw new DomainError("AW_BAD_REQUEST", `${key} 必须为字符串数组`, `传入字符串数组 ${key}`);
  }
  if (raw.length > maxItems) {
    throw new DomainError(
      "AW_BAD_REQUEST",
      `${key} 最多 ${maxItems} 项`,
      `缩减 ${key} 到 ${maxItems} 项以内`,
    );
  }
  const out: string[] = [];
  for (const item of raw as string[]) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.length > maxLen) {
      throw new DomainError(
        "AW_BAD_REQUEST",
        `${key} 单项超过最大长度 ${maxLen}`,
        `缩短 ${key} 单项到 ${maxLen} 字符以内`,
      );
    }
    if (!out.includes(trimmed)) out.push(trimmed);
  }
  return out;
}
