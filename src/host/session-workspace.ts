/**
 * 会话工作区根解析：从 DSH 工具执行上下文 `exec.agent.session.header.cwd` 读取宿主提供的会话目录。
 * 职责：限制为宿主提供的绝对路径 → realpath/目录校验 → 动态授予 FileGuard 只读根 → 记录最近一次会话工作区。
 * 边界：只信任 exec 宿主对象（agent/session/header），绝不从工具参数取路径；失败静默回退运行时默认 cwd。
 * 失败模式：exec 缺失/路径非法/目录不存在/realpath 失败 → 返回默认工作区（source:"default"）。
 * 质量属性：FR-37、FR-25、SEC-04、COMPAT-02、REL-04。
 */
import { promises as fs } from "node:fs";
import path from "node:path";
import { SESSION_ROOT_MAX, type FileGuard } from "../stores/file-guard";

export interface WorkspaceRootResolution {
  dir: string;
  source: "session" | "default";
}

export interface WorkspaceResolver {
  /** 解析本次工具执行对应的工作区根；无有效会话目录时回退默认 cwd。 */
  resolve: (exec?: unknown) => Promise<WorkspaceRootResolution>;
  /** 最近一次成功解析的会话工作区；尚未解析时回退默认 cwd（供无会话上下文的健康探测使用）。 */
  currentDir: () => string;
}

const MAX_CWD_CHARS = 4096;

function readHeaderCwd(container: unknown): unknown {
  if (!container || typeof container !== "object") return undefined;
  const session = (container as { session?: unknown }).session;
  if (!session || typeof session !== "object") return undefined;
  const header = (session as { header?: unknown }).header;
  if (!header || typeof header !== "object") return undefined;
  return (header as { cwd?: unknown }).cwd;
}

/** 从宿主 ToolExecution 形状中提取会话 cwd；拒绝相对路径、空串、超长与控制字符。 */
export function extractSessionCwd(exec: unknown): string | undefined {
  if (!exec || typeof exec !== "object") return undefined;
  const rec = exec as { agent?: unknown; session?: unknown; header?: unknown };
  const ownHeader = rec.header && typeof rec.header === "object" ? rec.header : undefined;
  const rawCandidates = [
    readHeaderCwd(rec.agent),
    readHeaderCwd(rec),
    (ownHeader as { cwd?: unknown } | undefined)?.cwd,
  ];
  for (const raw of rawCandidates) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_CWD_CHARS || trimmed.includes("\0")) continue;
    if (!path.isAbsolute(trimmed)) continue;
    return path.resolve(trimmed);
  }
  return undefined;
}

/** 构造工作区解析器；动态授予的根仅来自宿主会话 cwd 的真实目录。 */
export function createWorkspaceResolver(guard: FileGuard, fallbackDir: string): WorkspaceResolver {
  const fallback = path.resolve(fallbackDir);
  let lastSessionDir: string | undefined;
  return {
    async resolve(exec?: unknown): Promise<WorkspaceRootResolution> {
      const candidate = extractSessionCwd(exec);
      if (candidate) {
        try {
          const real = await fs.realpath(candidate);
          const stat = await fs.stat(real);
          if (stat.isDirectory()) {
            // 动态只读根按最近使用窗口回收（PATH-4），不再永久累积跨会话目录。
            guard.addRoot(real, { dynamicLimit: SESSION_ROOT_MAX });
            lastSessionDir = real;
            return { dir: real, source: "session" };
          }
        } catch {
          /* 会话目录不可用：回退默认工作区，不阻断工具调用 */
        }
      }
      return { dir: fallback, source: "default" };
    },
    currentDir(): string {
      return lastSessionDir ?? fallback;
    },
  };
}
