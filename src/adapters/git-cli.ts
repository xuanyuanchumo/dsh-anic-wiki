/**
 * 系统 git CLI 安全执行适配器：固定参数数组、不经 shell、禁交互、禁 hooks、超时与输出脱敏。
 * 职责：为本地仓库维护与远端同步提供最小受控 git 原语。
 * 边界：不存凭据；不执行远端配置/任意子命令；输出截断并脱敏；不向日志暴露 stderr 原文。
 * 失败模式：git 缺失返回 unavailable；超时/非零退出返回结构化结果供上层分类。
 * 质量属性：FR-44、FR-45、SEC-02、SEC-03、REL-05。
 */
import { spawn } from "node:child_process";
import { killProcessTree } from "./kill-tree";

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

/**
 * 允许透传给 git 子进程的环境变量白名单（PROC-1，ANIC-69）。
 *
 * 为什么必须白名单而不是"追加几个键"：git 会读取大量环境变量来定位配置与外部程序，
 * 其中 `GIT_CONFIG_COUNT`/`GIT_CONFIG_KEY_n`/`GIT_CONFIG_VALUE_n` 可在**任意** git 调用前
 * 注入配置，例如 `core.fsmonitor=<任意可执行>`——它是 fsmonitor 而非 hook，
 * `-c core.hooksPath=` 完全拦不住，等于本插件每次 runGit 都会执行被注入的命令。
 * 同理 `GIT_SSH_COMMAND`/`SSH_ASKPASS` 可在 fetch/push 时执行任意命令。
 *
 * 因此只保留进程运行与本地化真正需要的键；代理变量单独处理以便用户仍能走公司网络。
 */
const ENV_ALLOW_EXACT = new Set([
  "PATH",
  "Path",
  "PATHEXT",
  "SystemRoot",
  "SystemDrive",
  "windir",
  "ComSpec",
  "TEMP",
  "TMP",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "USERNAME",
  "USER",
  "LANG",
  "LC_ALL",
  "TZ",
  "NODE_ENV",
]);

/** 允许的代理/证书变量前缀（大小写不敏感比较）。 */
const ENV_ALLOW_PREFIX = ["HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "ALL_PROXY"];

/** Windows 上区分大小写敏感度不同，统一大写比较。 */
function envKeyAllowed(key: string): boolean {
  const upper = key.toUpperCase();
  if (ENV_ALLOW_EXACT.has(key) || ENV_ALLOW_EXACT.has(upper)) return true;
  return ENV_ALLOW_PREFIX.includes(upper);
}

/**
 * 构造 git 子进程环境：只透传白名单键 + 强制禁交互/禁外挂程序。
 * 显式固定 SSRF/注入相关键为空，即使上游环境里存在也被覆盖。
 */
export function buildGitEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (!envKeyAllowed(key)) continue;
    env[key] = value;
  }
  return {
    ...env,
    // 禁交互（无 TTY 提问、无凭据管理器弹窗、无非交互凭据 helper）。
    GIT_TERMINAL_PROMPT: "0",
    GCM_INTERACTIVE: "never",
    GIT_ASKPASS: "",
    // 空 core.sshCommand 与空 SSH_ASKPASS：不允许外部命令替我们握手或索要口令。
    SSH_ASKPASS: "",
    GIT_SSH_COMMAND: "",
    // 稳定输出便于解析（不依赖用户 locale）。
    LC_ALL: "C",
    LANG: "C",
    // 禁分页器与外部 diff/driver：二者都可能执行任意程序。
    GIT_PAGER: "cat",
    PAGER: "cat",
    GIT_EXTERNAL_DIFF: "",
    GIT_DIFF_OPTS: "",
  };
}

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

/**
 * 固定注入的 git 配置：禁 hooks、禁 fsmonitor、禁外部协议处理器、禁分页、禁凭据 helper。
 * 这些是 git "隐式执行外部程序"的主要入口，必须在每次调用前钉死。
 *
 * 注意 `protocol.file.allow` 保持默认（允许）：本地 git 模式下远端可能就是本机路径/bare 仓库，
 * 而 `file://` 传输不会执行外部程序，不构成注入面。真正危险的是 `ext::`（可执行任意命令），
 * 已由 `protocol.ext.allow=never` 阻断。
 */
const FIXED_CONFIG = [
  "-c",
  "core.hooksPath=",
  "-c",
  "core.fsmonitor=false",
  "-c",
  "protocol.ext.allow=never",
  "-c",
  "core.pager=cat",
  "-c",
  "credential.helper=",
] as const;

/**
 * 执行 git 子命令；固定注入安全配置与受控环境，不经过 shell。
 *
 * 超时清理策略（PROC-2）：使用 `spawn` 而非 `execFile`，以便：
 * 1. POSIX 下设 `detached: true`，让 git 成为进程组组长，超时可 `kill(-pid)` 清理整棵树；
 * 2. Windows 下用 `taskkill /T /F` 递归终止孙进程（`execFile.timeout` 只杀直接子进程）；
 * 3. 自行累计 stdout/stderr 字节数并执行 maxBuffer 限制，超限同样清理进程树，
 *    避免残留子进程继续向已结算的 Promise 写入。
 */
export function runGit(args: readonly string[], options: GitRunOptions): Promise<GitRunResult> {
  const fixed = [...FIXED_CONFIG, ...args];
  const timeout = options.timeoutMs ?? 30_000;
  const maxBuffer = options.maxBuffer ?? 1024 * 1024;
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let child: ReturnType<typeof spawn> | undefined;
    let out = "";
    let err = "";
    let outBytes = 0;
    let errBytes = 0;
    const meta = options.signal ? { signal: options.signal } : {};

    function abortTree(): void {
      const pid = child?.pid;
      if (pid === undefined) return;
      void killProcessTree({ pid }).catch(() => undefined);
    }

    function onAbort(): void {
      abortTree();
      finish({
        ok: false,
        code: null,
        stdout: "",
        stderr: "aborted",
        unavailable: false,
        timedOut: false,
        ...meta,
      });
    }

    function finish(result: GitRunResult): void {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
      options.signal?.removeEventListener("abort", onAbort);
      resolve(result);
    }

    if (options.signal?.aborted) {
      finish({
        ok: false,
        code: null,
        stdout: "",
        stderr: "aborted",
        unavailable: false,
        timedOut: false,
        ...meta,
      });
      return;
    }

    try {
      child = spawn("git", fixed, {
        cwd: options.cwd,
        windowsHide: true,
        // POSIX 下让子进程成为进程组组长，killProcessTree 才能清理整棵树；
        // Windows 无进程组语义，由 taskkill /T 递归处理。
        detached: process.platform !== "win32",
        env: buildGitEnv(),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (spawnErr) {
      finish({
        ok: false,
        code: null,
        stdout: "",
        stderr: cleanOutput(spawnErr instanceof Error ? spawnErr.message : String(spawnErr)),
        unavailable: (spawnErr as NodeJS.ErrnoException)?.code === "ENOENT",
        timedOut: false,
        ...meta,
      });
      return;
    }

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      if (settled) return;
      outBytes += Buffer.byteLength(chunk, "utf8");
      if (outBytes > maxBuffer) {
        abortTree();
        finish({
          ok: false,
          code: null,
          stdout: cleanOutput(out),
          stderr: `stdout exceeded maxBuffer (${maxBuffer} bytes)`,
          unavailable: false,
          timedOut: false,
          ...meta,
        });
        return;
      }
      out += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      if (settled) return;
      errBytes += Buffer.byteLength(chunk, "utf8");
      if (errBytes > maxBuffer) {
        abortTree();
        finish({
          ok: false,
          code: null,
          stdout: cleanOutput(out),
          stderr: `stderr exceeded maxBuffer (${maxBuffer} bytes)`,
          unavailable: false,
          timedOut: false,
          ...meta,
        });
        return;
      }
      err += chunk;
    });
    child.on("error", (spawnErr: NodeJS.ErrnoException) => {
      if (settled) return;
      finish({
        ok: false,
        code: null,
        stdout: cleanOutput(out),
        stderr: cleanOutput(err || spawnErr.message),
        unavailable: spawnErr.code === "ENOENT",
        timedOut: false,
        ...meta,
      });
    });
    child.on("close", (code) => {
      if (code === 0) {
        finish({
          ok: true,
          code: 0,
          stdout: cleanOutput(out),
          stderr: cleanOutput(err),
          unavailable: false,
          timedOut: false,
          ...meta,
        });
        return;
      }
      finish({
        ok: false,
        code: typeof code === "number" ? code : null,
        stdout: cleanOutput(out),
        stderr: cleanOutput(err || `git exited with code ${String(code)}`),
        unavailable: false,
        timedOut: false,
        ...meta,
      });
    });

    timer = setTimeout(() => {
      abortTree();
      finish({
        ok: false,
        code: null,
        stdout: "",
        stderr: `timeout after ${timeout}ms`,
        unavailable: false,
        timedOut: true,
        ...meta,
      });
    }, timeout);
    timer.unref?.();
    options.signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** 探测系统 git 是否可用。 */
export async function gitAvailable(cwd: string): Promise<boolean> {
  const res = await runGit(["--version"], { cwd, timeoutMs: 5000 });
  return res.ok && res.stdout.startsWith("git version ");
}
