/**
 * 宿主能力探测（不预言版本，只探测能力）。
 * 职责：同步探测可选服务/事件面，输出去重缺失列表供 status 与降级策略使用。
 * 边界：只读 ctx.get/ctx.on 存在性；不调用服务方法；不抛异常。
 * 失败模式：任何读取异常按缺失处理。
 * 质量属性：COMPAT-02、OBS-06、EXT-03。
 */
import { getService, type HostCtxLike } from "./ctx-get";

export const CAPABILITIES = [
  "tools",
  "preStep",
  "sessionEvent",
  "sessionRecords",
  "sessionQuery",
  "approval",
  "jobs",
  "settings",
  "webServer",
  "commands",
  "systemPromptContext",
  "llm",
  "subprocess",
  "webFetch",
] as const;

export type CapabilityName = (typeof CAPABILITIES)[number];

export interface HostProbeResult {
  present: Record<CapabilityName, boolean>;
  available: number;
  total: number;
  missing: CapabilityName[];
  text: string;
}

export function probeHost(ctx: unknown): HostProbeResult {
  const c = ctx as HostCtxLike | undefined;
  const read = (name: string): any => getService(ctx, name);
  const tools = read("tools");
  const approval = read("approval");
  const webServer = read("webServer");
  const systemPrompt = read("systemPrompt");
  const sessions = read("sessions");
  const sessionStore = read("sessionStore");
  const sessionRecords = read("sessionRecords");
  const sessionQuery = read("sessionQuery");
  const present: Record<CapabilityName, boolean> = {
    tools: typeof tools?.register === "function",
    preStep: typeof c?.on === "function",
    sessionEvent: typeof c?.on === "function",
    // 真实 DSH 0.3 的实验 write 接缝禁止外部插件调用；只有宿主显式暴露写方法才算能力存在。
    sessionRecords: Boolean(
      typeof sessionRecords?.append === "function" ||
      typeof sessions?.appendPluginRecord === "function" ||
      typeof sessionStore?.appendPluginRecord === "function",
    ),
    // 只读会话语料查询：Phase 2A 会话复盘只依赖 listSessions/filterEvents，缺失时优雅跳过。
    sessionQuery: Boolean(
      typeof sessionQuery?.listSessions === "function" &&
      typeof sessionQuery?.filterEvents === "function",
    ),
    approval: Boolean(
      approval &&
      (typeof approval.request === "function" ||
        typeof approval.ask === "function" ||
        typeof approval.approve === "function"),
    ),
    jobs: typeof read("jobs")?.start === "function",
    settings: typeof read("settings")?.configure === "function",
    webServer: typeof webServer?.register === "function",
    commands: typeof read("commands")?.register === "function",
    systemPromptContext: typeof systemPrompt?.context === "function",
    llm: typeof read("llm")?.stream === "function",
    subprocess: typeof read("subprocess")?.spawn === "function",
    webFetch: typeof read("web")?.fetch === "function",
  };
  const missing = CAPABILITIES.filter((k) => !present[k]);
  const available = CAPABILITIES.length - missing.length;
  return {
    present,
    available,
    total: CAPABILITIES.length,
    missing,
    text: `caps=${available}/${CAPABILITIES.length}${missing.length ? ` missing=${missing.join(",")}` : ""}`,
  };
}
