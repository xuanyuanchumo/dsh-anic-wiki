/**
 * 运行期装配支撑：证据索引打开与内存回退、UI 启用状态、工具注册与宿主钩子接线。
 * 边界：不持有全局状态；不直写 Vault；仅把已装配 runtime/session 接到宿主 ctx。
 * 失败模式：SQLite 失败回退内存索引并追加 degraded；工具注册失败计入统计并标 tools 降级。
 * 质量属性：FR-28、FR-40、EXT-03、REL-05、OBS-02、MNT-01。
 */
import { SqliteFts5Index } from "../adapters/sqlite-fts5-index";
import { MemoryLexicalIndex } from "../adapters/memory-lexical-index";
import { buildTools, registerTools } from "../tools";
import type { ToolRuntime } from "../tools/types";
import type { AnicWikiConfig } from "../contracts/config";
import type { HostLogger } from "./ctx-get";
import { safeOn } from "./ctx-get";
import type { SessionIntegration } from "./session-integration";
import type { RuntimeLifecycle } from "./runtime-lifecycle";
import { mountSystemPromptContext } from "./prompt-context";
import { registerCommands } from "../commands";

export async function openEvidenceIndex(
  evidenceDb: string,
  degraded: string[],
  logger: HostLogger,
): Promise<SqliteFts5Index | MemoryLexicalIndex> {
  try {
    const sqlite = new SqliteFts5Index(evidenceDb);
    await sqlite.open();
    return sqlite;
  } catch (err) {
    degraded.push("sqlite");
    logger.warn?.(
      `anic-wiki: SQLite FTS5 不可用，回退内存索引：${err instanceof Error ? err.message : String(err)}`,
    );
    const memory = new MemoryLexicalIndex();
    await memory.open();
    return memory;
  }
}

export function runtimeUiState(
  probe: { present: { webServer: boolean } },
  cfg: AnicWikiConfig,
): { enabled: boolean; reason: string } {
  const enabled = cfg.ui.enabled && probe.present.webServer;
  const reason = !cfg.ui.enabled
    ? "config:ui.enabled=false"
    : !probe.present.webServer
      ? "host:webServer missing"
      : "";
  return { enabled, reason };
}

export function registerRuntimeTools(
  ctx: unknown,
  runtime: ToolRuntime,
  cfg: AnicWikiConfig,
  logger: HostLogger,
  lifecycle: RuntimeLifecycle,
  toolStats: { registered: number; failed: number },
  degraded: string[],
): () => void {
  return registerTools(
    ctx,
    buildTools(runtime),
    cfg.compat.legacyToolNames,
    logger,
    (report) => {
      if (report.ok) {
        toolStats.registered += 1;
      } else {
        toolStats.failed += 1;
        if (!degraded.includes("tools")) degraded.push("tools");
      }
    },
    lifecycle,
  );
}

export function registerRuntimeCommands(
  ctx: unknown,
  runtime: ToolRuntime,
  logger: HostLogger,
): () => void {
  return registerCommands(ctx, runtime, logger);
}

export function wireRuntimeHooks(
  ctx: unknown,
  session: SessionIntegration,
  logger: HostLogger,
  disposers: Array<() => void>,
): void {
  const preStepDispose = safeOn(
    ctx,
    "agent/pre-step",
    (payload: unknown, next: () => Promise<any>) => session.handlePreStep(payload as never, next),
    logger,
  );
  if (preStepDispose) disposers.push(preStepDispose);
  const sessionEventDispose = safeOn(
    ctx,
    "session/event",
    (payload: unknown, second?: unknown) => session.handleSessionEvent(payload, second),
    logger,
  );
  if (sessionEventDispose) disposers.push(sessionEventDispose);
  const promptDispose = mountSystemPromptContext(ctx, () => session.snapshotText(), logger);
  if (promptDispose) disposers.push(promptDispose);
}
