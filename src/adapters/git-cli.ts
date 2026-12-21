/**
 * 系统 git CLI 安全执行适配器：固定参数数组、不经 shell、禁交互、禁 hooks、超时与输出脱敏。
 * 职责：为本地仓库维护与远端同步提供最小受控 git 原语。
 * 边界：不存凭据；不执行远端配置/任意子命令；输出截断并脱敏；不向日志暴露 stderr 原文。
 * 失败模式：git 缺失返回 unavailable；超时/非零退出返回结构化结果供上层分类。
 * 质量属性：FR-44、FR-45、SEC-02、SEC-03、REL-05。
 */
import { execFile } from "node:child_process";

export interface GitRunResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  unavailable: boolean;
  timedOut: boolean;
  signal?: AbortSignal;
}

export interface GitRunOptions {
  cwd: string;
  timeoutMs?: number;
  maxBuffer?: number;
  signal?: AbortSignal;
}

const MAX_OUTPUT_CHARS = 500;

function cleanOutput(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return (
    raw
      .replace(/https?:\/\/[^/\s:@]+(?::[^/\s@]*)?@/gi, "https://***@")
      .replace(/\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]+/g, "***")
      // eslint-disable-next-line no-control-regex -- 有意剥离控制字符
      .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ")
      .trim()
      .slice(0, MAX_OUTPUT_CHARS)
  );
}

export function redactGitError(raw: string): string {
  return cleanOutput(raw);
}

/** 执行 git 子命令；固定注入空 core.hooksPath 与禁交互环境变量，不经过 shell。 */
export function runGit(args: readonly string[], options: GitRunOptions): Promise<GitRunResult> {
  const fixed = ["-c", "core.hooksPath=", ...args];
  const timeout = options.timeoutMs ?? 30_000;
  const maxBuffer = options.maxBuffer ?? 1024 * 1024;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: GitRunResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    if (options.signal?.aborted) {
      finish({
        ok: false,
        code: null,
        stdout: "",
        stderr: "aborted",
        unavailable: false,
        timedOut: false,
        signal: options.signal,
      });
      return;
    }
    try {
      execFile(
        "git",
        fixed,
        {
          cwd: options.cwd,
          timeout,
          maxBuffer,
          windowsHide: true,
          env: {
            ...process.env,
            GIT_TERMINAL_PROMPT: "0",
            GCM_INTERACTIVE: "never",
            GIT_ASKPASS: "",
            LC_ALL: "C",
          },
          ...(options.signal ? { signal: options.signal } : {}),
        },
        (err, stdout, stderr) => {
          const errObj = err as
            | (NodeJS.ErrnoException & {
                code?: string | number;
                killed?: boolean;
                signal?: string;
              })
            | null;
          if (!errObj) {
            finish({
              ok: true,
              code: 0,
              stdout: cleanOutput(stdout),
              stderr: cleanOutput(stderr),
              unavailable: false,
              timedOut: false,
            });
            return;
          }
          const errnoCode = typeof errObj.code === "string" ? errObj.code : undefined;
          const numericCode = typeof errObj.code === "number" ? errObj.code : null;
          const unavailable = errnoCode === "ENOENT";
          const timedOut = errObj.killed === true || errObj.signal === "SIGTERM";
          finish({
            ok: false,
            code: numericCode,
            stdout: cleanOutput(stdout),
            stderr: cleanOutput(stderr || errObj.message),
            unavailable,
            timedOut,
            ...(options.signal ? { signal: options.signal } : {}),
          });
        },
      );
    } catch (err) {
      finish({
        ok: false,
        code: null,
        stdout: "",
        stderr: cleanOutput(err instanceof Error ? err.message : String(err)),
        unavailable: (err as NodeJS.ErrnoException)?.code === "ENOENT",
        timedOut: false,
      });
    }
  });
}

/** 探测系统 git 是否可用。 */
export async function gitAvailable(cwd: string): Promise<boolean> {
  const res = await runGit(["--version"], { cwd, timeoutMs: 5000 });
  return res.ok && res.stdout.startsWith("git version ");
}
