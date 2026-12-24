/**
 * 运行期装配：配置/存储/引擎/工具/命令/宿主钩子 → 可释放 RuntimeHandle；SQLite 失败回退内存并标 degraded。
 * 边界：宿主事件细节在 session-integration；审批编排在 publisher；状态装配在 status；不在此处直写 Vault。
 */
import path from "node:path";
import { createLiveConfig, schemaState } from "../config";
import { ERRORBOOK_DIR } from "../contracts/constants";
import type { ActivityEvent } from "../contracts/events";
import type { VectorLane } from "../contracts/ports";
import { buildKnowledgeBaseDescriptors } from "../shared/knowledge-bases";
import { QueueStore } from "../stores/queue-store";
import { ProposalStore } from "../stores/proposal-store";
import { ErrorBookStore } from "../stores/errorbook-store";
import { SqliteFts5Index } from "../adapters/sqlite-fts5-index";
import { MemoryLexicalIndex } from "../adapters/memory-lexical-index";
import { VaultFsStore } from "../adapters/vault-fs-store";
import { NoneVectorLane } from "../adapters/none-vector-lane";
import { createSubprocessExtractor } from "../adapters/extract-subprocess";
import { RecallEngine } from "../engines/recall";
import { ImportService } from "../engines/import-service";
import { CaptureQueue } from "../engines/capture-queue";
import { CompilerEngine } from "../engines/compiler";
import { GovernanceEngine } from "../engines/governance";
import { resolveLogger, safeOn, type HostLogger } from "./ctx-get";
import { probeHost } from "./host-probe";
import { deterministicIdFactory, makeIdFactory } from "./host-adapter";
import { ApprovalAdapter } from "./approval-adapter";
import { SessionIntegration } from "./session-integration";
import { mountRuntimeUiRoutes } from "./runtime-ui";
import { mountSystemPromptContext } from "./prompt-context";
import { configureSettings } from "./settings-adapter";
import { createJobsAdapter } from "./jobs-adapter";
import { startQueueWorker } from "./queue-worker";
import { createLlmAdapter } from "./llm-adapter";
import { createWebFetcher } from "./web-adapter";
import { createObservabilityRuntime } from "./observability-runtime";
import { createProposalPublisher } from "./publisher";
import { createSessionReviewService } from "./session-review-service";
import { createStatusProvider } from "./status";
import { createConsoleService } from "./console-service";
import { createRuntimeOps } from "./ops-service";
import { createMaintenanceService } from "./maintenance-service";
import { createHealthLoader } from "./console-health";
import { probeWorkspaceBaseline } from "./workspace-baseline-probe";
import { createStorageRuntime } from "./storage-runtime";
import { createSnapshotImportHook } from "./import-hook";
import { createWorkspaceResolver } from "./session-workspace";
import {
  createRuntimeCleanup,
  RuntimeLifecycle,
  type RuntimeCleanupParts,
} from "./runtime-lifecycle";
import { defaultSaveSessionRecord, hostVersion } from "./session-records";
import { buildTools, registerTools } from "../tools";
import { PLUGIN_VERSION } from "../version";
import type { ToolRuntime } from "../tools/types";
import { registerCommands } from "../commands";
import type { RuntimeHandle, RuntimeOptions } from "./runtime-types";

export type { RuntimeHandle, RuntimeOptions } from "./runtime-types";

export async function createRuntime(
  ctx: unknown,
  rawConfig: unknown,
  options: RuntimeOptions = {},
): Promise<RuntimeHandle> {
  const now = options.now ?? (() => new Date());
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const logger: HostLogger = resolveLogger(ctx);
  const lifecycle = new RuntimeLifecycle();
  const disposers: Array<() => void> = [];
  const cleanupParts: RuntimeCleanupParts = { lifecycle, logger, disposers };
  try {
    const live = createLiveConfig(rawConfig);
    const cfg = live.config;
    const kbDescriptors = () => buildKnowledgeBaseDescriptors(cfg.knowledgeBases.custom);
    const degraded: string[] = [];
    if (schemaState().degraded) degraded.push("schema");
    let emit: (event: ActivityEvent) => void = () => undefined;
    const storage = await createStorageRuntime({
      env,
      cwd,
      storage: cfg.storage,
      getLiveStorage: () => cfg.storage,
      vectorLane: options.vectorLane,
      degraded,
      logger,
      now,
      emit: (event) => emit(event),
      ...(options.remoteUrlValidator ? { remoteUrlValidator: options.remoteUrlValidator } : {}),
    });
    cleanupParts.storage = storage;
    const paths = storage.paths;
    const guard = storage.guard;
    const vectorLane: VectorLane = options.vectorLane ?? new NoneVectorLane();
    const degradedNow = (): string[] => {
      const list = [...live.degraded(), ...degraded, ...storage.degraded()];
      if (cfg.evidence.vector.enabled && vectorLane.kind !== "embedding") list.push("vector");
      return Array.from(new Set(list));
    };
    const workspaceResolver = createWorkspaceResolver(guard, cwd);
    // 证据索引：优先 SQLite FTS5，失败回退内存并显式标记 degraded
    let index: SqliteFts5Index | MemoryLexicalIndex;
    try {
      const sqlite = new SqliteFts5Index(paths.evidenceDb);
      await sqlite.open();
      index = sqlite;
    } catch (err) {
      degraded.push("sqlite");
      logger.warn?.(
        `anic-wiki: SQLite FTS5 不可用，回退内存索引：${err instanceof Error ? err.message : String(err)}`,
      );
      index = new MemoryLexicalIndex();
      await index.open();
    }
    cleanupParts.index = index;
    const wiki = new VaultFsStore(paths.vaultDir, guard, { rawDir: paths.rawDir });
    const queueStore = new QueueStore(paths.queueFile, guard);
    await queueStore.load(now().toISOString()).catch(() => undefined);
    const proposals = new ProposalStore(paths.vaultDir, guard, {
      retentionDays: () => cfg.governance.proposalRetentionDays,
      maxCount: () => cfg.governance.proposalMaxCount,
      now: () => now().getTime(),
    });
    await proposals.maintenance(now().getTime()).catch(() => undefined);
    const errorBook = new ErrorBookStore({
      guard,
      filePath: path.join(paths.vaultDir, ERRORBOOK_DIR, "errorbook.json"),
    });
    await errorBook.load(now().toISOString()).catch((err: unknown) => {
      degraded.push("errorbook");
      logger.warn?.(
        `anic-wiki: Error Book 加载失败，使用空错误簿：${err instanceof Error ? err.message : String(err)}`,
      );
    });
    cleanupParts.errorBook = errorBook;

    // 观测：volatile 开关即时启停；disabled 时不落盘并清理观测目录
    const observability = createObservabilityRuntime({
      dir: paths.observabilityDir,
      guard,
      now,
      enabled: () => cfg.observability.enabled,
      retentionDays: () => cfg.observability.retentionDays,
    });
    await observability.ready;
    cleanupParts.observability = observability;
    emit = (event: ActivityEvent): void => {
      observability.emit(event);
    };
    const idFactory = options.idSeed ? deterministicIdFactory(options.idSeed) : makeIdFactory(now);
    const recall = new RecallEngine({ index, wiki, config: cfg, vectorLane, now, idFactory });
    const llm = createLlmAdapter(ctx, logger);
    const compiler = new CompilerEngine({
      wiki,
      proposals,
      errorBook,
      index,
      now,
      idFactory,
      llm,
      llmEnabled: () => cfg.compilation.llm.enabled,
      defaultKbId: () => cfg.knowledgeBases.defaultWrite,
      proposalTtlDays: () => cfg.governance.proposalRetentionDays,
    });
    const governance = new GovernanceEngine(now, emit);
    const approval = new ApprovalAdapter(ctx, logger);
    const probe = probeHost(ctx);
    const jobs = createJobsAdapter(ctx, logger);
    const publishProposal = createProposalPublisher({
      approval,
      proposals,
      wiki,
      now,
      emit,
      onCommitted: (proposal) => storage.onProposalCommitted(proposal),
    });
    const webFetch = createWebFetcher(ctx, logger);
    const importer = new ImportService({
      index,
      guard,
      config: cfg,
      now,
      emit,
      extractor: createSubprocessExtractor(ctx, logger),
      ...(webFetch ? { webFetch } : {}),
      workspaceDir: cwd,
      onImported: createSnapshotImportHook({ guard, paths, wiki, degraded, logger, now }),
    });

    storage.bind({ importer, index });
    await storage.runStartupKnowledgeTasks();

    const queue = new CaptureQueue({
      queue: queueStore,
      proposals,
      wiki,
      now,
      emit,
      proposalTtlDays: () => cfg.governance.proposalRetentionDays,
      onProposal: async (proposal) => {
        try {
          await publishProposal(proposal);
        } catch (err) {
          logger.warn?.(
            `anic-wiki: 捕获提案提交失败：${err instanceof Error ? err.message : String(err)}`,
          );
          // 交回 CaptureQueue 记为失败并由队列 worker 重试，避免提案永久停留在 pending。
          throw err;
        }
      },
    });
    const worker = startQueueWorker({
      queue,
      queueStore,
      now,
      logger,
      jobs,
    });
    cleanupParts.worker = worker;
    const uiState = (): { enabled: boolean; reason: string } => {
      const enabled = cfg.ui.enabled && probe.present.webServer;
      const reason = !cfg.ui.enabled
        ? "config:ui.enabled=false"
        : !probe.present.webServer
          ? "host:webServer missing"
          : "";
      return { enabled, reason };
    };
    const toolStats = { registered: 0, failed: 0 };
    // status 先于 session 创建；用 ref 承接，wiring 读取时再解引用。
    let sessionRef: SessionIntegration | undefined;
    const status = createStatusProvider({
      probe,
      config: cfg,
      degraded: degradedNow,
      index,
      wiki,
      proposals,
      recall,
      ui: uiState,
      hostVersion: () => hostVersion(ctx),
      tools: () => ({ ...toolStats }),
      knowledgeBases: kbDescriptors,
      storage: () => storage.status(),
      // session 在下方创建；用闭包延迟解析，避免装配顺序耦合。
      wiring: () => (sessionRef ? sessionRef.wiringStatus() : undefined),
    });
    const consoleService = createConsoleService({
      ctx,
      config: cfg,
      descriptors: kbDescriptors,
      index,
      wiki,
      governance,
      health: createHealthLoader({
        listPages: () => wiki.listPages(),
        now,
        probeBaseline: () =>
          probeWorkspaceBaseline(importer, index, workspaceResolver.currentDir()),
        probeStorage: () => storage.health(),
        degraded: degradedNow,
      }),
      degraded: degradedNow,
      restartRequired: () => storage.pendingRestart(),
      llm,
      now,
      logger,
    });
    const srOpts = { ctx, config: cfg, now, wiki, proposals, logger };
    const sessionReview = createSessionReviewService(srOpts);
    const runtime: ToolRuntime = {
      version: PLUGIN_VERSION,
      config: cfg,
      probe,
      now,
      logger,
      emit,
      index,
      wiki,
      proposals,
      errorBook,
      recall,
      importer,
      compiler,
      jobs,
      governance,
      queue,
      sessionReview,
      resolveWorkspaceDir: workspaceResolver.resolve,
      degraded: degradedNow,
      status,
      storage,
      publishProposal,
    };
    const saveRecord = options.saveSessionRecord ?? defaultSaveSessionRecord;
    const session = new SessionIntegration({
      version: PLUGIN_VERSION,
      config: cfg,
      logger,
      now,
      emit,
      recall,
      queue,
      queueStore,
      worker,
      probe,
      degraded: degradedNow,
      vaultAvailable: () => wiki.kind === "fs",
      proposalCount: () => proposals.pendingCount(),
      saveSessionRecord: saveRecord,
    });
    cleanupParts.session = session;
    sessionRef = session;
    const settingsResult = configureSettings(ctx, logger);
    if (settingsResult.configured) disposers.push(settingsResult.dispose);
    else if (probe.present.settings) degraded.push("settings");
    disposers.push(
      registerTools(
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
      ),
    );
    disposers.push(registerCommands(ctx, runtime, logger));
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
    const ops = createRuntimeOps({
      index,
      wiki,
      proposals,
      compiler,
      errorBook,
      storage,
      maintenance: createMaintenanceService({
        storage,
        now,
        warn: (m) => logger.warn?.(m),
      }),
      kbDescriptors,
      cfg,
      now,
      degraded: degradedNow,
    });
    const uiDisposer = mountRuntimeUiRoutes({
      ctx,
      logger,
      routePrefix: () => cfg.ui.routePrefix,
      enabled: () => cfg.ui.enabled,
      knownKbIds: () => kbDescriptors().map((kb) => kb.id),
      status,
      maxSearchResults: () => cfg.ui.maxSearchResults,
      recall,
      proposals,
      consoleService,
      ops,
    });
    if (uiDisposer) disposers.push(uiDisposer);
    // 宿主卸载释放由 index.apply 返回的清理函数（Cordis effect）负责；直接调用 createRuntime 的调用方使用 handle.dispose。
    const dispose = createRuntimeCleanup(cleanupParts);
    return {
      version: PLUGIN_VERSION,
      config: cfg,
      paths,
      runtime,
      session,
      disposers,
      dispose,
    };
  } catch (err) {
    await createRuntimeCleanup(cleanupParts)();
    throw err;
  }
}
