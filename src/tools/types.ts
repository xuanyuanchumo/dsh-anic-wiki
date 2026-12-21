/**
 * 工具注册的共享运行期契约（工具层只依赖接口，不依赖宿主实现）。
 * 职责：定义 ToolRuntime、工具定义形状与统一输出 schema。
 * 边界：无宿主导入；只读运行期服务。
 * 失败模式：N/A。
 * 质量属性：FR-09..17、MNT-01、COMPAT-04。
 */
import type { AnicWikiConfig } from "../config";
import type { ActivityEvent } from "../contracts/events";
import type { JsonSchema } from "../contracts/tools";
import type { ToolEnvelope } from "../contracts/errors";
import { compactJson } from "../contracts/errors";
import type { StatusDto } from "../shared/dto";
import type { CompilerEngine } from "../engines/compiler";
import type { GovernanceEngine } from "../engines/governance";
import type { ImportService } from "../engines/import-service";
import type { RecallEngine } from "../engines/recall";
import type { CaptureQueue } from "../engines/capture-queue";
import type { ErrorBookStore } from "../stores/errorbook-store";
import type { ProposalStore } from "../stores/proposal-store";
import type { LexicalIndex, ProposalRecord, WikiStore } from "../contracts/ports";
import type { HostProbeResult } from "../host/host-probe";
import type { HostLogger } from "../host/ctx-get";
import type { JobsAdapter } from "../host/jobs-adapter";
import type { SessionReviewRunner } from "../host/session-review-service";
import type { WorkspaceRootResolution } from "../host/session-workspace";
import type { StorageController } from "../host/storage-runtime";

export interface PublishResult {
  status: "committed" | "denied" | "pending" | "unavailable";
  proposalId: string;
  pageId: string;
  sha256?: string;
  detail?: string;
}

export interface ToolRuntime {
  version: string;
  config: AnicWikiConfig;
  probe: HostProbeResult;
  now: () => Date;
  logger: HostLogger;
  emit: (event: ActivityEvent) => void;
  index: LexicalIndex;
  wiki: WikiStore;
  proposals: ProposalStore;
  errorBook: ErrorBookStore;
  recall: RecallEngine;
  importer: ImportService;
  compiler: CompilerEngine;
  jobs?: JobsAdapter;
  governance: GovernanceEngine;
  queue: CaptureQueue;
  sessionReview: SessionReviewRunner;
  /** 解析当前工具执行对应的会话工作区根（exec.agent.session.header.cwd → 默认 cwd）。 */
  resolveWorkspaceDir: (exec?: unknown) => Promise<WorkspaceRootResolution>;
  degraded: () => string[];
  status: () => Promise<StatusDto>;
  storage: StorageController;
  publishProposal: (proposal: ProposalRecord, hostExec?: unknown) => Promise<PublishResult>;
}

export interface ToolOutput {
  schema: JsonSchema;
  /** DSH 真实工具契约要求的投影函数：把通过 schema 校验的 value 转成模型可见内容块。 */
  render: (args: unknown, value: unknown) => Array<{ type: "text"; text: string }>;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: JsonSchema;
  output: ToolOutput;
  execute: (args: unknown, exec?: unknown, host?: unknown) => Promise<ToolEnvelope>;
}

export const OUTPUT_SCHEMA: JsonSchema = {
  type: "object",
  required: ["ok", "text", "code", "fix", "degraded"],
  additionalProperties: true,
  properties: {
    ok: { type: "boolean" },
    text: { type: "string" },
    data: { type: "object" },
    code: { oneOf: [{ type: "string" }, { type: "null" }] },
    fix: { oneOf: [{ type: "string" }, { type: "null" }] },
    degraded: { type: "boolean" },
  },
};

/** 模型可见投影：优先紧凑 text，失败信封附带修复建议；不暴露内部堆栈。 */
export function renderToolOutput(
  _args: unknown,
  value: unknown,
): Array<{ type: "text"; text: string }> {
  const env = (value && typeof value === "object" ? value : {}) as Partial<ToolEnvelope>;
  let text = typeof env.text === "string" ? env.text : "";
  if (text.length === 0) {
    try {
      text = JSON.stringify(compactJson(value)) ?? "（无文本输出）";
    } catch {
      text = "（输出序列化失败）";
    }
  }
  const fix =
    typeof env.fix === "string" && env.fix.length > 0 && !text.includes(env.fix)
      ? `\n修复建议：${env.fix}`
      : "";
  return [{ type: "text", text: `${text}${fix}` }];
}

export function makeTool(
  name: string,
  description: string,
  parameters: JsonSchema,
  execute: ToolDefinition["execute"],
): ToolDefinition {
  return {
    name,
    description,
    parameters,
    output: { schema: OUTPUT_SCHEMA, render: renderToolOutput },
    execute,
  };
}
