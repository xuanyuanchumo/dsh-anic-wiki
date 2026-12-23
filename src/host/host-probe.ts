/**
 * 宿主能力探测（不预言版本，只探测能力）。
 * 职责：同步探测可选服务/事件面，输出去重缺失列表供 status 与降级策略使用。
 * 边界：只读 ctx.get/ctx.on 存在性；不调用服务方法；不抛异常。
 * 失败模式：任何读取异常按缺失处理。
 *
 * ANIC-69 变更（基于宿主 asar 实证）：
 *   - `preStep` / `sessionEvent` 无法通过内省证明：宿主 Cordis 的 `ctx.on(name, fn)` 对任意
 *     事件名都注册成功，运行期不校验。因此这两项从 `present`（已证实）移入 `assumed`（已声明），
 *     不计入 available 分子，避免 `caps=14/14` 全绿而召回/捕获实际一条不触发的静默失效。
 *     真实接线状态由 SessionIntegration 首次派发打点后经 status 的 recallWired 暴露。
 *   - `settings` 探测对齐实际用法：读路径需要 describe，写路径需要 update；只探测 configure
 *     会让"能打开设置页但保存必失败"迟迟不降级。拆为 settings / settingsWrite。
 *   - 新增 `modelSelection`（agentDefaultModel）与 `layout`（client 侧），此前完全未探测。
 * 质量属性：COMPAT-02、OBS-06、EXT-03、REL-05。
 */
import { getService, type HostCtxLike } from "./ctx-get";

/** 可被内省证实的服务类能力。 */
export const CAPABILITIES = [
  "tools",
  "sessionRecords",
  "sessionQuery",
  "approval",
  "jobs",
  "settings",
  "settingsWrite",
  "modelSelection",
  "webServer",
  "commands",
  "systemPromptContext",
  "llm",
  "subprocess",
  "webFetch",
] as const;

/**
 * 只能"声明"、无法内省证实的事件类能力。
 * 宿主对未声明事件名同样注册成功，故只能由实际派发打点来确认接线。
 */
export const ASSUMED_CAPABILITIES = ["preStep", "sessionEvent"] as const;

export type CapabilityName = (typeof CAPABILITIES)[number];
export type AssumedCapabilityName = (typeof ASSUMED_CAPABILITIES)[number];

export interface HostProbeResult {
  /** 已证实的服务能力。 */
  present: Record<CapabilityName, boolean>;
  /** 仅声明、需运行期打点确认的事件能力。 */
  assumed: Record<AssumedCapabilityName, boolean>;
  /** 已证实能力数（不含 assumed）。 */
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
  const settings = read("settings");
  const defaultModel = read("agentDefaultModel");
  const present: Record<CapabilityName, boolean> = {
    tools: typeof tools?.register === "function",
    // 真实 DSH 的实验 write 接缝禁止外部插件调用；只有宿主显式暴露写方法才算能力存在。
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
    // 设置页读路径（describe/peek）与写路径（update）分开探测：
    // 只有 configure 时设置页能打开但保存必失败，不应计为完整可用。
    settings: Boolean(
      typeof settings?.configure === "function" && typeof settings?.describe === "function",
    ),
    settingsWrite: Boolean(typeof settings?.update === "function"),
    // 默认模型选择：设置页模型卡片与 awiki 学习辅助的模型来源。
    modelSelection: Boolean(
      typeof defaultModel?.saveSelection === "function" ||
      typeof defaultModel?.currentSelection === "function",
    ),
    webServer: typeof webServer?.register === "function",
    commands: typeof read("commands")?.register === "function",
    systemPromptContext: typeof systemPrompt?.context === "function",
    llm: typeof read("llm")?.stream === "function",
    subprocess: typeof read("subprocess")?.spawn === "function",
    webFetch: typeof read("web")?.fetch === "function",
  };
  // 事件总线存在只能说明"能注册"，不能说明"宿主会派发"。
  const assumed: Record<AssumedCapabilityName, boolean> = {
    preStep: typeof c?.on === "function",
    sessionEvent: typeof c?.on === "function",
  };
  const missing = CAPABILITIES.filter((k) => !present[k]);
  const available = CAPABILITIES.length - missing.length;
  const assumedOff = ASSUMED_CAPABILITIES.filter((k) => !assumed[k]);
  return {
    present,
    assumed,
    available,
    total: CAPABILITIES.length,
    missing,
    text: `caps=${available}/${CAPABILITIES.length}${
      missing.length ? ` missing=${missing.join(",")}` : ""
    }${assumedOff.length ? ` unassumed=${assumedOff.join(",")}` : ""}`,
  };
}
