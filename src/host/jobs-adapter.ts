/**
 * 宿主后台任务适配（FR-24）：经 ctx.get('jobs') 把异步任务包装为 JobSpec/Hooks。
 * 职责：启动受控后台任务、映射进度/日志/取消与终态、提取工具调用上下文（owner/toolCall）。
 * 边界：仅通过 ctx.get('jobs') 访问服务；不保存业务状态；不直接等待宿主任务。
 * 失败模式：jobs 缺失或 start 抛错返回 {ok:false, reason}，调用方同步回退并标 degraded:jobs。
 * 质量属性：FR-24、COMPAT-02、REL-05。
 */
import { getService, type HostLogger } from "./ctx-get";

export interface JobProgressSink {
  /** 追加一行仅观察者可见的日志输出。 */
  append(text: string): void;
  /** 更新模型/观察者可见的实时进度行。 */
  progress(line: string): void;
  /** 宿主要求取消时触发。 */
  signal: AbortSignal;
}

export interface JobToolCallLike {
  callId: string;
  rootCallId: string;
}

export interface StartJobOptions {
  /** 任务类型前缀（由宿主生成 `<kind>-<short-uuid>`）。 */
  kind: string;
  /** 面向模型/用户的一行标签。 */
  label: string;
  owner?: string;
  toolCall?: JobToolCallLike;
  outputLimitBytes?: number;
  task: (job: JobProgressSink) => unknown;
}

export interface JobOutcomeLike {
  status: "completed" | "killed" | "failed";
  detail?: string;
  result?: string;
}

export interface StartJobSuccess {
  ok: true;
  jobId: string;
  done: Promise<JobOutcomeLike>;
}

export interface StartJobFailure {
  ok: false;
  reason: string;
}

export type StartJobResult = StartJobSuccess | StartJobFailure;

export interface JobContextHints {
  owner?: string;
  toolCall?: JobToolCallLike;
}

function firstString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim() !== "") return value;
  }
  return undefined;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function resultText(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return "[unserializable]";
  }
}

/** 从工具执行上下文提取 owner 会话与 toolCall 标识（缺失时返回空对象，启动无主任务）。 */
export function extractJobContext(exec: unknown): JobContextHints {
  if (!exec || typeof exec !== "object") return {};
  const obj = exec as Record<string, unknown>;
  const agent =
    obj.agent && typeof obj.agent === "object" ? (obj.agent as Record<string, unknown>) : undefined;
  const agentSession =
    agent?.session && typeof agent.session === "object"
      ? (agent.session as Record<string, unknown>)
      : undefined;
  const session =
    obj.session && typeof obj.session === "object"
      ? (obj.session as Record<string, unknown>)
      : undefined;
  const owner = firstString(agentSession?.id, agent?.sessionId, obj.sessionId, session?.id);
  const callId = firstString(obj.callId);
  const rootCallId = firstString(obj.rootCallId, callId);
  const hints: JobContextHints = {};
  if (owner) hints.owner = owner;
  if (callId && rootCallId) hints.toolCall = { callId, rootCallId };
  return hints;
}

export class JobsAdapter {
  private readonly service: { start?: (spec: unknown) => unknown } | undefined;

  constructor(
    ctx: unknown,
    private readonly logger?: HostLogger,
  ) {
    const raw = getService(ctx, "jobs");
    this.service =
      raw && typeof raw === "object" ? (raw as { start?: (spec: unknown) => unknown }) : undefined;
  }

  get available(): boolean {
    return typeof this.service?.start === "function";
  }

  /**
   * 启动后台任务：同步返回 jobId 与完成 Promise；任务体在微任务启动，取消通过 AbortSignal 传播。
   * 宿主预检拒绝（无 controller/owner 不存活/达到上限）会回退为 {ok:false} 由调用方同步执行。
   */
  startTask(options: StartJobOptions): StartJobResult {
    if (!this.available || !this.service || typeof this.service.start !== "function") {
      return { ok: false, reason: "jobs_unavailable" };
    }
    const controller = new AbortController();
    let cancelled = false;
    let cancelReason: string | undefined;
    let donePromise: Promise<JobOutcomeLike> | undefined;
    try {
      const jobId = this.service.start({
        kind: options.kind,
        label: options.label,
        ...(options.owner ? { owner: options.owner } : {}),
        ...(options.toolCall ? { toolCall: options.toolCall } : {}),
        ...(options.outputLimitBytes ? { outputLimitBytes: options.outputLimitBytes } : {}),
        run: (handle: {
          append?: (text: string, opts?: { channel?: string }) => void;
          updateProgress?: (line: string) => void;
        }) => {
          const sink: JobProgressSink = {
            append: (text: string) => {
              try {
                handle?.append?.(String(text), { channel: "log" });
              } catch {
                /* 输出环写入失败不阻断任务 */
              }
            },
            progress: (line: string) => {
              try {
                handle?.updateProgress?.(String(line));
              } catch {
                /* 进度更新失败不阻断任务 */
              }
            },
            signal: controller.signal,
          };
          donePromise = Promise.resolve()
            .then(() => options.task(sink))
            .then(
              (value): JobOutcomeLike => {
                if (cancelled) return { status: "killed", detail: cancelReason ?? "cancelled" };
                const result = resultText(value);
                return result === undefined
                  ? { status: "completed" }
                  : { status: "completed", result };
              },
              (err): JobOutcomeLike => {
                if (cancelled) return { status: "killed", detail: cancelReason ?? "cancelled" };
                return { status: "failed", detail: errorText(err).slice(0, 200) };
              },
            );
          return {
            cancel: (reason?: string) => {
              if (cancelled) return;
              cancelled = true;
              cancelReason = reason;
              controller.abort(reason);
            },
            done: donePromise,
          };
        },
      });
      if (typeof jobId !== "string" || jobId.trim() === "") {
        return { ok: false, reason: "jobs_start_no_id" };
      }
      return {
        ok: true,
        jobId,
        done: donePromise ?? Promise.resolve({ status: "failed", detail: "task_not_started" }),
      };
    } catch (err) {
      const reason = errorText(err);
      this.logger?.warn?.(`anic-wiki: jobs.start 失败，回退同步执行：${reason}`);
      return { ok: false, reason };
    }
  }
}

export function createJobsAdapter(ctx: unknown, logger?: HostLogger): JobsAdapter {
  return new JobsAdapter(ctx, logger);
}
