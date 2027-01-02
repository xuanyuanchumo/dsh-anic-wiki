/**
 * 运行期装配：配置/存储/引擎/工具/命令/宿主钩子 → 可释放 RuntimeHandle；SQLite 失败回退内存并标 degraded。
 * 边界：宿主事件细节在 session-integration；审批编排在 publisher；状态装配在 status；不在此处直写 Vault。
 */
import path from "node:path";
import { createLiveConfig, schemaState } from "../config";
import { ERRORBOOK_DIR } from "../contracts/constants";
import type { ActivityEvent } from "../contracts/events";
import { buildKnowledgeBaseDescriptors } from "../shared/knowledge-bases";
import { QueueStore } from "../stores/queue-store";
import { ProposalStore } from "../stores/proposal-store";
import { ErrorBookStore } from "../stores/errorbook-store";
import { VaultFsStore } from "../adapters/vault-fs-store";
import { createSubprocessExtractor } from "../adapters/extract-subprocess";
import { RecallEngine } from "../engines/recall";
import { ImportService } from "../engines/import-service";
import { CaptureQueue } from "../engines/capture-queue";
import { CompilerEngine } from "../engines/compiler";
import { GovernanceEngine } from "../engines/governance";
import { resolveLogger, type HostLogger } from "./ctx-get";
import { probeHost } from "./host-probe";
import { deterministicIdFactory, makeIdFactory } from "./host-adapter";
import { ApprovalAdapter } from "./approval-adapter";
import { SessionIntegration } from "./session-integration";
import { mountRuntimeUiRoutes } from "./runtime-ui";
import {
  openEvidenceIndex,
  registerRuntimeCommands,
  registerRuntimeTools,
  runtimeUiState,
  wireRuntimeHooks,
} from "./runtime-support";
import { configureSettings } from "./settings-adapter";
import { createJobsAdapter } from "./jobs-adapter";
import { startQueueWorker } from "./queue-worker";
import { createLlmAdapter } from "./llm-adapter";
import { createWebFetcher } from "./web-adapter";
import { createObservabilityRuntime } from "./observability-runtime";
import { createProposalPublisher } from "./publisher";
import { createStatusProvider } from "./status";
import { createConsoleService } from "./console-service";
import { buildRuntimeOps, buildSessionReview } from "./runtime-ops-wrapper";
import { createHealthLoader } from "./console-health";
import { probeWorkspaceBaseline } from "./workspace-baseline-probe";
import { createStorageRuntime } from "./storage-runtime";
import { createVectorLaneSlot } from "./vector-lane-runtime";
import { createSnapshotImportHook } from "./import-hook";
import { createWorkspaceResolver } from "./session-workspace";
import { createProposalStats } from "./runtime-proposal-stats";
import {
  createRuntimeCleanup,
  RuntimeLifecycle,
  type RuntimeCleanupParts,
} from "./runtime-lifecycle";
import { defaultSaveSessionRecord, hostVersion } from "./session-records";
import { PLUGIN_VERSION } from "../version";
import type { ToolRuntime } from "../tools/types";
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
    // 向量 lane：注入优先；否则内置本地哈希 embedding lane（离线、无网络/密钥，复用 derived/vectors.sqlite 缓存）。
    const vectorSlot = createVectorLaneSlot(options.vectorLane, now);
    const vectorLane = vectorSlot.lane;
    const storage = await createStorageRuntime({
      env,
      cwd,
      storage: cfg.storage,
      getLiveStorage: () => cfg.storage,
      vectorLane,
      degraded,
      logger,
      now,
      emit: (event) => emit(event),
      ...(options.remoteUrlValidator ? { remoteUrlValidator: options.remoteUrlValidator } : {}),
    });
    cleanupParts.storage = storage;
    const paths = storage.paths;
    const guard = storage.guard;
    const degradedNow = (): string[] => {
      const list = [...live.degraded(), ...degraded, ...storage.degraded()];
      if (cfg.evidence.vector.enabled && vectorLane.kind !== "embedding") list.push("vector");
      return Array.from(new Set(list));
    };
    const workspaceResolver = createWorkspaceResolver(guard, cwd);
    // 证据索引：优先 SQLite FTS5，失败回退内存并显式标记 degraded
    const index = await openEvidenceIndex(paths.evidenceDb, degraded, logger);
    vectorSlot.bind(index);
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
    const llm = createLlmAdapter(ctx, logger, () => cfg.model);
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
      ui: () => runtimeUiState(probe, cfg),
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
      proposalStats: createProposalStats(proposals),
    });
    const sessionReview = buildSessionReview(ctx, cfg, now, wiki, proposals, logger);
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
      saveSessionRecord: options.saveSessionRecord ?? defaultSaveSessionRecord,
    });
    cleanupParts.session = session;
    sessionRef = session;
    const settingsResult = configureSettings(ctx, logger);
    if (settingsResult.configured) disposers.push(settingsResult.dispose);
    else if (probe.present.settings) degraded.push("settings");
    disposers.push(registerRuntimeTools(ctx, runtime, cfg, logger, lifecycle, toolStats, degraded));
    disposers.push(registerRuntimeCommands(ctx, runtime, logger));
    wireRuntimeHooks(ctx, session, logger, disposers);
    const ops = buildRuntimeOps({
      index,
      wiki,
      proposals,
      compiler,
      errorBook,
      storage,
      maintenanceStorage: storage,
      kbDescriptors,
      cfg,
      now,
      degraded: degradedNow,
      ...(logger.warn ? { warn: (m: string) => logger.warn?.(m) } : {}),
    });
    const uiDisposer = mountRuntimeUiRoutes({
      ctx,
      logger,
      routePrefix: () => cfg.ui.routePrefix,
      enabled: () => cfg.ui.enabled,
      knownKbIds: () => kbDescriptors().map((kb) => kb.id),
      status,
      maxSearchResults: () => cfg.ui.maxSearchResults,
      recall: {
        searchEvidence: (query, opts) => recall.searchEvidence(query, opts),
        searchWiki: (query, opts) =>
          recall.searchWiki(query, {
            topK: opts.topK,
            ...(opts.offset !== undefined ? { offset: opts.offset } : {}),
            ...(opts.kbIds && opts.kbIds.length > 0 ? { kbIds: opts.kbIds } : {}),
          }),
        listTraces: (limit, offset) => recall.listTraces(limit, offset),
      },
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
