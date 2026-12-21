/**
 * 宿主入口：导出 name / inject / Config / apply，单行组合运行期装配。
 * 职责：apply 只调用 createRuntime 并记录激活日志，返回 Cordis 兼容的清理函数；异常不把宿主拖垮。
 * 边界：不直接注册工具/路由/事件（在 host/runtime.ts 组装）；不读环境变量（路径解析在 host 层）。
 * 失败模式：装配失败记录 error 日志并返回 undefined（其余插件继续运行）。
 * 质量属性：COMPAT-01/02、REL-05、EXT-03。
 */
type KnowledgeBaseKind = "general" | "experience" | "project" | "custom";
type KnowledgeBaseCaptureMode = "off" | "proposal";
interface KnowledgeBaseCustomConfig {
  id: string;
  label: string;
  description: string;
  captureMode: KnowledgeBaseCaptureMode;
}
interface KnowledgeBaseSummaryDto {
  id: string;
  kind: KnowledgeBaseKind;
  label: string;
  description: string;
  builtin: boolean;
  captureMode: KnowledgeBaseCaptureMode;
  documents: number;
  pages: number;
}
interface AnicWikiConfig {
  evidence: {
    maxSourceBytes: number;
    vector: {
      enabled: boolean;
    };
  };
  knowledgeBases: {
    /** 新建页面/导入文档未显式指定 kb 时的默认写入知识库（必为注册表内 id）。 */
    defaultWrite: string;
    /** 逐轮召回的默认知识库范围；空数组表示全部知识库。 */
    recallScope: string[];
    /** 配置化扩展知识库（最多 16 个；非法条目剔除并降级）。 */
    custom: KnowledgeBaseCustomConfig[];
  };
  compilation: {
    autoCapture: {
      mode: "off" | "proposal";
    };
    llm: {
      enabled: boolean;
    };
  };
  recall: {
    enabled: boolean;
    route: "auto" | "evidence" | "wiki" | "both";
    deadlineMs: number;
    maxTokens: number;
    evidenceMaxTokens: number;
    wikiMaxTokens: number;
    topK: number;
    wikiTopK: number;
    snapshotMaxTokens: number;
  };
  governance: {
    approvalRequired: boolean;
    proposalRetentionDays: number;
    proposalMaxCount: number;
  };
  observability: {
    enabled: boolean;
    retentionDays: number;
  };
  audit: {
    sessionRecords: boolean;
  };
  ui: {
    enabled: boolean;
    routePrefix: string;
    maxSearchResults: number;
    refreshIntervalMs: number;
  };
  compat: {
    legacyToolNames: boolean;
  };
}
declare let Config: unknown;
/**
 * 本地观测事件、会话插件记录类型与 source 常量。
 * 职责：事件/记录命名与载荷类型（只含 ID、哈希、枚举、计数）。
 * 边界：零 Node 依赖；不得放入正文/路径/凭据。
 * 失败模式：N/A。
 * 质量属性：OBS-01、SEC-03、COMPAT-05。
 */
declare const EVENT_TYPES: {
  readonly recall: "recall";
  readonly inject: "inject";
  readonly ingest: "ingest";
  readonly capture: "capture";
  readonly approval: "approval";
  readonly degrade: "degrade";
  readonly error: "error";
  readonly feedback: "feedback";
};
type EventType = (typeof EVENT_TYPES)[keyof typeof EVENT_TYPES];
interface ActivityEvent {
  ts: string;
  type: EventType;
  [key: string]: unknown;
}
interface AppliesTo {
  language?: string;
  versionRange?: string;
  environment?: string;
}
interface QueryContext {
  language?: string;
  version?: string;
  environment?: string;
}
type DocumentSourceType = "file" | "web" | "workspace_scan" | "session_review";
interface DocumentSourceMeta {
  sourceUrl?: string;
  requestedUrl?: string;
  siteDomain?: string;
  pageTitle?: string;
  fetchedAt?: string;
  statusCode?: number;
  truncated?: boolean;
  contentType?: string;
  workspaceName?: string;
  workspaceHash?: string;
  capturedAt?: string;
  scannedFiles?: string[];
  extractTool?: string;
}
interface ChunkInput {
  ordinal: number;
  headingPath: string;
  content: string;
  contentHash: string;
  start: number;
  end: number;
}
interface DocumentInput {
  docId: string;
  sourcePath: string;
  sourceName: string;
  sha256: string;
  byteSize: number;
  chunks: ChunkInput[];
  /** 所属知识库；缺省按 general 处理（兼容旧调用方）。 */
  kbId?: string;
  /** 来源类型；缺省按 file 处理（兼容旧调用方）。 */
  sourceType?: DocumentSourceType;
  /** 受控来源元数据（站点/抓取时间/工作区哈希等；不含本地绝对路径）。 */
  sourceMeta?: DocumentSourceMeta;
}
interface StoredDocument {
  docId: string;
  sourceName: string;
  sourcePath: string;
  sha256: string;
  byteSize: number;
  chunkCount: number;
  importedAt: string;
  /** 所属知识库；旧索引升级后默认 general。 */
  kbId?: string;
  /** 来源类型；旧索引升级后默认 file。 */
  sourceType?: DocumentSourceType;
  sourceMeta?: DocumentSourceMeta;
}
interface StoredChunk extends ChunkInput {
  docId: string;
  chunkId: number;
}
interface SearchHit {
  docId: string;
  chunkId: number;
  ordinal: number;
  headingPath: string;
  content: string;
  start: number;
  end: number;
  score: number;
  rawScore: number;
}
interface SearchQuery {
  query: string;
  topK: number;
  docId?: string;
  /** 限定知识库范围；undefined 表示全部，空数组表示无结果。 */
  kbIds?: string[];
  /** 限定来源类型；undefined 表示全部，空数组表示无结果。 */
  sourceTypes?: DocumentSourceType[];
}
interface LexicalIndex {
  readonly kind: "sqlite-fts5" | "memory";
  open(): Promise<void>;
  close(): void;
  replaceDocument(doc: DocumentInput, importedAt: string): Promise<void>;
  hasDocument(docId: string): Promise<boolean>;
  getDocument(docId: string): Promise<StoredDocument | undefined>;
  listDocuments(): Promise<StoredDocument[]>;
  getChunk(docId: string, chunkId: number): Promise<StoredChunk | undefined>;
  listChunks(docId: string): Promise<StoredChunk[]>;
  search(query: SearchQuery): Promise<SearchHit[]>;
  documentCount(): Promise<number>;
  chunkCount(): Promise<number>;
  indexHash(): Promise<string>;
  clear(): Promise<void>;
}
interface PageRecord {
  pageId: string;
  title: string;
  type: "entity" | "concept" | "comparison" | "project" | "query" | "daily" | "other";
  aliases: string[];
  tags: string[];
  summary: string;
  body: string;
  sources: string[];
  updated: string;
  contentHash: string;
  sha256: string;
  /** 所属知识库；缺省按页面类型推断（project → project，其余 general）。 */
  kbId?: string;
  /** 适用范围（语言/版本范围/环境），用于检索软降权与健康巡检。 */
  appliesTo?: AppliesTo;
  /** 生效起始时点（ISO），as-of 查询过滤。 */
  validFrom?: string;
  /** 失效时点（ISO，<= 查询时点则不再活跃）。 */
  validUntil?: string;
  /** 被同库页面取代时指向新页面 ID（设置即视为不活跃）。 */
  supersededBy?: string;
}
interface PagePatch {
  operation: "create" | "update" | "append";
  title: string;
  type: PageRecord["type"];
  aliases: string[];
  tags: string[];
  summary: string;
  body: string;
  sources: string[];
  /** 目标知识库；缺省保留现有页面归属，新页面按类型推断。 */
  kbId?: string;
  /** 适用范围；提案/更新未提供时沿用现有页面值。 */
  appliesTo?: AppliesTo;
  validFrom?: string;
  validUntil?: string;
  supersededBy?: string;
}
interface ProposalRecord {
  proposalId: string;
  kind: "chronicle" | "page" | "repair";
  targetPageId: string;
  baseSha256: string | null;
  patch: PagePatch;
  sources: string[];
  summary: string;
  origin: "capture" | "memory_save" | "compile" | "lint" | "session_review";
  originRef: string;
  status: "pending" | "committed" | "denied" | "expired";
  createdAt: string;
  expiresAt: string;
  /** 提案归属知识库（可由 patch.kbId 回填）。 */
  kbId?: string;
}
/** 原始页面来源记录：供 lint 校验未归一化的 frontmatter 与文件名一致性。 */
interface PageSourceRecord {
  page: PageRecord;
  /** 原始 Markdown；缺省时 lint 不能校验 frontmatter 原文。 */
  raw?: string;
  /** 仅由文件名推导的页面 ID（不含 frontmatter pageId）。 */
  filePageId?: string;
}
interface WikiStore {
  readonly kind: "fs" | "memory";
  listPages(): Promise<PageRecord[]>;
  /** 可选：返回原始 Markdown 与文件名推导 ID；缺省时 lint 退化为仅校验归一化 PageRecord。 */
  listPageSources?(): Promise<PageSourceRecord[]>;
  getPage(pageId: string): Promise<PageRecord | undefined>;
  readIndex(): Promise<string | undefined>;
  writeIndex(content: string): Promise<void>;
  commit(proposal: ProposalRecord, nowIso: string): Promise<{
    pageId: string;
    sha256: string;
  }>;
}
interface VectorLane {
  readonly kind: "none" | "embedding";
  search(query: string, topK: number): Promise<Array<{
    docId: string;
    chunkId: number;
    score: number;
  }>>;
}
interface CompileLlmRequest {
  title: string;
  summary: string;
  facts: string[];
  sources: string[];
  relatedPageIds: string[];
}
interface CompileLlmEnhancement {
  summary?: string;
  facts?: string[];
}
type CompileLlmEnhanceResult = {
  ok: true;
  value: CompileLlmEnhancement;
  provider: string;
  model: string;
} | {
  ok: false;
  reason: string;
};
interface DraftLlmValidationRequest {
  pageId: string;
  title: string;
  body: string;
  sources: string[];
  relatedPages: Array<{
    pageId: string;
    summary: string;
  }>;
}
interface DraftLlmSuggestion {
  errorType: "llm_content" | "llm_consistency";
  detail: string;
}
type DraftLlmValidateResult = {
  ok: true;
  suggestions: DraftLlmSuggestion[];
  provider: string;
  model: string;
} | {
  ok: false;
  reason: string;
};
/** 宿主 LLM 增强端口（引擎只依赖此接口，不直接访问宿主 ctx）。 */
interface LlmEnhancer {
  readonly available: boolean;
  enhanceCompile(request: CompileLlmRequest): Promise<CompileLlmEnhanceResult>;
  validateDraft(request: DraftLlmValidationRequest): Promise<DraftLlmValidateResult>;
}
interface DocumentExtractRequest {
  format: "docx" | "pdf";
  realPath: string;
  sourceName: string;
}
type DocumentExtractResult = {
  ok: true;
  text: string;
  tool: string;
} | {
  ok: false;
  reason: string;
};
/** 可选二进制文档提取端口（默认无适配器 → docx/pdf 返回 AW_IMPORT_UNSUPPORTED）。 */
interface DocumentExtractor {
  readonly kind: "subprocess" | "none";
  readonly available: boolean;
  /** 可选按格式能力查询；缺省等价于 available，用于内置 DOCX 回退等部分能力。 */
  canExtract?(format: "docx" | "pdf"): boolean;
  extract(request: DocumentExtractRequest): Promise<DocumentExtractResult>;
}
interface QueueItem {
  key: string;
  sessionHash: string;
  turn: number;
  seq: number;
  state: "pending" | "running" | "done" | "failed" | "dead";
  attempts: number;
  leaseUntil?: number;
  reason: string;
  enqueuedAt: string;
  /** 目标知识库；旧队列条目缺省时由提案构建回退 general。 */
  kbId?: string;
  userText?: string;
  assistantText?: string;
}
/**
 * Cordis 安全访问助手（可选服务只经 ctx.get，永不触碰未声明属性）。
 * 职责：getService/safeEffect/safeOn/logger 回退。
 * 边界：不缓存服务；不改变宿主 API 语义。
 * 失败模式：缺失/抛错返回 undefined；注册失败只记日志不抛出。
 * 质量属性：COMPAT-02、EXT-03、REL-05。
 */
interface HostLogger {
  info?(message: string): void;
  warn?(message: string): void;
  error?(message: string): void;
}
interface RuntimePaths {
  home: string;
  evidenceDir: string;
  evidenceDb: string;
  vaultDir: string;
  queueFile: string;
  observabilityDir: string;
  cacheDir: string;
}
interface ReadableInfo {
  realPath: string;
  size: number;
}
declare class FileGuard {
  readonly roots: string[];
  private tmpCounter;
  constructor(roots: string[]);
  /** 追加只读允许根（仅由宿主会话 cwd 的真实目录经 resolver 调用；单调扩展、去重）。 */
  addRoot(root: string): void;
  isInside(target: string, base: string): boolean;
  /** 解析真实路径并确认位于某个允许根下、不是符号链接、是普通文件且不超限。 */
  resolveReadable(input: string, options: {
    maxBytes: number;
    base?: string;
  }): Promise<ReadableInfo>;
  /** 校验 pageId 仅允许 kebab-case 且禁止路径穿越。 */
  resolvePagePath(vaultDir: string, pageId: string): string;
  /** 逐段 lstat 校验根内路径：拒绝符号链接、非目录中间段与类型不符；缺失可按需放行。 */
  private assertSafePath;
  ensureDir(dir: string): Promise<void>;
  readTextIfExists(file: string, options?: {
    maxBytes?: number;
  }): Promise<string | undefined>;
  /** 原子写：临时文件（独占创建）+ fsync + rename；失败清理临时文件。 */
  atomicWrite(file: string, content: string | Uint8Array, options?: {
    maxBytes?: number;
  }): Promise<void>;
  /** Windows 上杀毒/并发读取可能瞬时占用目标文件：rename 遇 EPERM/EACCES/EBUSY 短暂退避重试（≤4 次）。 */
  private renameWithRetry;
  /** 删除文件；不存在时静默返回；拒绝符号链接与非普通文件。 */
  remove(file: string): Promise<void>;
  /** 递归删除受管目录（仅观测目录等内部清理）；拒绝符号链接目录。 */
  removeDir(dir: string): Promise<void>;
  listDir(dir: string): Promise<string[]>;
}
declare class QueueStore {
  readonly filePath: string;
  private readonly guard;
  private readonly leaseMs;
  private items;
  private loaded;
  private writeChain;
  constructor(filePath: string, guard: FileGuard, leaseMs?: number);
  private enqueue;
  load(nowIso: string): Promise<void>;
  private persist;
  list(): QueueItem[];
  size(): number;
  has(key: string): boolean;
  private activeCount;
  /** 每个终态仅保留最近 QUEUE_TERMINAL_KEEP 条（按 enqueuedAt/key 排序）。 */
  private pruneTerminalLocked;
  /** 入队（按 key 幂等）；仅对 pending+running 限流，满队列返回 {ok:false, reason:'queue_full'}。 */
  add(item: QueueItem): Promise<{
    ok: boolean;
    duplicate?: boolean;
    reason?: string;
  }>;
  /** 领取最早 pending 条目，置 running 并写 leaseUntil。 */
  claim(nowMs: number): Promise<QueueItem | null>;
  complete(key: string): Promise<void>;
  /** 失败重试：attempts<3 回 pending，否则 dead；终态裁剪最近 50。 */
  fail(key: string, reason: string): Promise<"pending" | "dead" | "missing">;
  /** 过期租约回收：running 且 leaseUntil<=now 置回 pending。 */
  recoverExpired(nowMs: number): Promise<number>;
  /** 清理终态超额条目：done/failed/dead 各保留最近 50 条，返回移除数量。 */
  pruneDone(): Promise<number>;
  counts(): {
    pending: number;
    running: number;
    done: number;
    failed: number;
    dead: number;
  };
  /** 场景测试用：直接替换队列内容（仍经原子写）。 */
  replaceAll(items: QueueItem[]): Promise<void>;
}
interface ProposalStoreOptions {
  retentionDays?: number | (() => number);
  maxCount?: number | (() => number);
  committedKeep?: number;
  now?: () => number;
}
interface ProposalMaintenanceResult {
  expired: number;
  removed: number;
}
declare class ProposalStore {
  private readonly guard;
  private readonly options;
  readonly dir: string;
  private writeChain;
  constructor(vaultDir: string, guard: FileGuard, options?: ProposalStoreOptions);
  private enqueue;
  private retentionDays;
  private maxCount;
  private committedKeep;
  private nowMs;
  private fileOf;
  private listAllUnlocked;
  save(proposal: ProposalRecord): Promise<void>;
  get(proposalId: string): Promise<ProposalRecord | undefined>;
  listAll(): Promise<ProposalRecord[]>;
  findByOriginRef(originRef: string): Promise<ProposalRecord | undefined>;
  updateStatus(proposalId: string, status: ProposalRecord["status"]): Promise<ProposalRecord | undefined>;
  metadataForUi(limit: number, preloaded?: ProposalRecord[]): Promise<Array<Pick<ProposalRecord, "proposalId" | "kind" | "targetPageId" | "origin" | "status" | "summary" | "createdAt" | "sources" | "kbId">>>;
  pendingCount(): Promise<number>;
  private maintenanceUnlocked;
  /** 维护：过期 pending 标 expired；按留存/配额/committed 保留策略清理旧提案。 */
  maintenance(nowMs: number): Promise<ProposalMaintenanceResult>;
  expire(nowMs: number): Promise<number>;
}
interface CaptureQueueDeps {
  queue: QueueStore;
  proposals: ProposalStore;
  wiki: WikiStore;
  now: () => Date;
  emit?: (event: ActivityEvent) => void;
  onProposal?: (proposal: ProposalRecord) => Promise<void>;
}
declare class CaptureQueue {
  private readonly deps;
  constructor(deps: CaptureQueueDeps);
  enqueueTurn(input: {
    sessionId: string;
    sessionHash: string;
    turn: number;
    seq: number;
    userText: string;
    assistantText: string;
    memorySaveCalled?: boolean;
    vaultAvailable?: boolean;
    mode?: AnicWikiConfig["compilation"]["autoCapture"]["mode"];
    /** 目标知识库（缺省 general）。 */
    kbId?: string;
    /** 目标知识库捕获模式（缺省按 proposal 处理）。 */
    kbCaptureMode?: KnowledgeBaseCaptureMode;
  }): Promise<{
    outcome: "queued" | "skipped" | "duplicate";
    reason: string;
    key: string;
  }>;
  processNext(): Promise<boolean>;
  drain(maxSteps?: number): Promise<number>;
  private emit;
}
interface SearchItemDto {
  docId: string;
  chunkId: number;
  headingPath: string;
  snippet: string;
  score: number;
  offsets: {
    start: number;
    end: number;
  };
  /** 来源类型与受控元数据（网页 URL/站点/抓取时间、工作区哈希等）；旧索引可缺省。 */
  sourceType?: DocumentSourceType;
  sourceMeta?: DocumentSourceMeta;
}
interface SearchResultDto {
  items: SearchItemDto[];
  truncated: boolean;
  degradedReasons: string[];
}
interface RecallTraceItem {
  traceId: string;
  sessionHash: string;
  turn: number;
  route: "evidence" | "wiki" | "both" | "none";
  reason: string;
  latencyMs: number;
  tokens: {
    evidence: number;
    wiki: number;
    total: number;
  };
  droppedIds: string[];
  droppedPlanes?: "wiki" | "evidence" | "both" | null;
  degraded: boolean;
  createdAt: string;
  /** 本次召回生效的知识库范围；缺省/空数组表示全部知识库。 */
  kbScope?: string[];
  /** 本次召回推断/显式使用的版本查询上下文。 */
  queryContext?: QueryContext;
  /** 本次召回使用的 as-of 时点（ISO）。 */
  asOf?: string;
  /** 因适用性不匹配被软降权的页面与原因（仅页面 ID + 原因，不含正文）。 */
  applicabilityNotes?: Array<{
    pageId: string;
    reasons: string[];
  }>;
  /** 因 supersededBy/有效期/as-of 被硬过滤的页面 ID。 */
  ineligiblePageIds?: string[];
}
interface StatusDto {
  version: string;
  host: {
    version: string;
    caps: {
      available: number;
      total: number;
      missing: string[];
    };
    degraded: string[];
  };
  evidence: {
    backend: "sqlite-fts5" | "memory" | "unavailable";
    documents: number;
    chunks: number;
  };
  compilation: {
    vault: "fs" | "memory" | "unavailable";
    pages: number;
    proposalsPending: number;
  };
  observability: {
    enabled: boolean;
    retentionDays: number;
  };
  tools: {
    registered: number;
    failed: number;
  };
  lastRecall: RecallTraceItem | null;
  degraded: string[];
  ui: {
    enabled: boolean;
    reason: string;
  };
  /** 多知识库注册表与计数摘要；旧 Host 可缺省，客户端回退内置三类。 */
  knowledgeBases?: KnowledgeBaseSummaryDto[];
  /** 当前生效的默认写入与逐轮召回范围摘要；旧 Host 可缺省。 */
  knowledgeBaseConfig?: {
    defaultWrite: string;
    /** 空数组表示全部知识库。 */
    recallScope: string[];
  };
}
type IntentRoute = "evidence" | "wiki" | "both" | "none";
interface IntentFeatures {
  citation: number;
  accumulation: number;
  question: number;
  evidenceHitRate: number;
  wikiHitRate: number;
  longQuery: number;
}
interface IntentResult {
  route: IntentRoute;
  evidenceScore: number;
  wikiScore: number;
  features: IntentFeatures;
  featuresHash: string;
}
interface BudgetItem {
  id: string;
  plane: "evidence" | "wiki";
  tokens: number;
  score: number;
  rank: number;
  lane: string;
}
interface BudgetPlan {
  route: IntentRoute;
  inject: boolean;
  items: BudgetItem[];
  tokens: {
    evidence: number;
    wiki: number;
    total: number;
  };
  droppedIds: string[];
  droppedPlanes: "wiki" | "evidence" | "both" | null;
  reason: string;
}
interface IntentRouterPort {
  route(query: string): IntentResult;
  recordOutcome(outcome: {
    evidenceHit: boolean;
    wikiHit: boolean;
  }): void;
}
interface WikiSearchItem {
  pageId: string;
  title: string;
  score: number;
  type: string;
  summary: string;
  /** 页面声明的适用性（若存在）；供工具/前端展示与治理。 */
  appliesTo?: AppliesTo;
  /** 查询上下文与页面 appliesTo 不匹配时的软降权标记。 */
  applicabilityMismatch?: boolean;
  applicabilityReasons?: string[];
}
interface WikiSearchOptions {
  query: string;
  pages: PageRecord[];
  topK: number;
  temporalOn?: boolean;
  evidenceMeta?: Array<{
    id: string;
    score: number;
  }>;
  nowMs?: number;
  /** 查询时点（ISO）；设置后过滤 validFrom 晚于该时点的页面，并用该时点判定 validUntil。 */
  asOf?: string;
  /** 显式查询上下文；省略时由查询文本保守推断语言/版本。 */
  queryContext?: QueryContext;
}
interface RecallTraceFull extends RecallTraceItem {
  candidates: Array<{
    id: string;
    plane: "evidence" | "wiki";
    score: number;
  }>;
  budget: {
    max: number;
    evidence: number;
    wiki: number;
  };
  kbScope: string[];
  queryContext?: QueryContext;
  asOf?: string;
  applicabilityNotes?: Array<{
    pageId: string;
    reasons: string[];
  }>;
  ineligiblePageIds?: string[];
}
interface RecallResult {
  plan: BudgetPlan;
  trace: RecallTraceFull;
  messageText: string;
  evidenceItems: SearchItemDto[];
  wikiItems: WikiSearchItem[];
}
interface RecallDeps {
  index: LexicalIndex;
  wiki: WikiStore;
  config: AnicWikiConfig;
  router?: IntentRouterPort;
  vectorLane?: VectorLane;
  now?: () => Date;
  idFactory?: (prefix: string) => string;
  traceCapacity?: number;
}
declare class RecallEngine {
  private readonly deps;
  private readonly traces;
  private readonly recentOrder;
  private readonly router;
  private seq;
  constructor(deps: RecallDeps);
  getRouter(): IntentRouterPort;
  getLastTrace(): RecallTraceFull | null;
  getTrace(traceId: string): RecallTraceFull | null;
  listTraces(limit?: number): RecallTraceItem[];
  private nextTraceId;
  recall(input: {
    query: string;
    sessionHash?: string;
    turn?: number;
    /** 单次召回显式覆盖知识库范围；缺省读取配置 recallScope（空数组=全部）。 */
    kbIds?: string[];
  }): Promise<RecallResult>;
  /** 工具/UI 共用的只读证据检索（含 snippet 与降级原因）；按需启用注入的向量 lane。 */
  searchEvidence(query: string, options?: {
    topK?: number;
    docId?: string;
    mode?: "auto" | "lexical" | "hybrid";
    kbIds?: string[];
    sourceTypes?: DocumentSourceType[];
  }): Promise<{
    dto: SearchResultDto;
    degraded: boolean;
  }>;
  /** FR-13 Wiki 检索：结构化权重 + 图扩散 + 时间衰减 + 证据关联 RRF；供 memory_search 复用。 */
  searchWiki(query: string, options?: {
    topK?: number;
    temporalOn?: boolean;
    evidenceMeta?: WikiSearchOptions["evidenceMeta"];
    nowMs?: number;
    pages?: PageRecord[];
    kbIds?: string[];
    asOf?: string;
    queryContext?: QueryContext;
  }): Promise<{
    items: WikiSearchItem[];
    total: number;
    degraded: boolean;
    degradedReasons: string[];
    queryContext?: QueryContext;
    asOf?: string;
    ineligiblePageIds?: string[];
  }>;
}
declare const CAPABILITIES: readonly ["tools", "preStep", "sessionEvent", "sessionRecords", "sessionQuery", "approval", "jobs", "settings", "webServer", "commands", "systemPromptContext", "llm", "subprocess", "webFetch"];
type CapabilityName = (typeof CAPABILITIES)[number];
interface HostProbeResult {
  present: Record<CapabilityName, boolean>;
  available: number;
  total: number;
  missing: CapabilityName[];
  text: string;
}
interface JobProgressSink {
  /** 追加一行仅观察者可见的日志输出。 */
  append(text: string): void;
  /** 更新模型/观察者可见的实时进度行。 */
  progress(line: string): void;
  /** 宿主要求取消时触发。 */
  signal: AbortSignal;
}
interface JobToolCallLike {
  callId: string;
  rootCallId: string;
}
interface StartJobOptions {
  /** 任务类型前缀（由宿主生成 `<kind>-<short-uuid>`）。 */
  kind: string;
  /** 面向模型/用户的一行标签。 */
  label: string;
  owner?: string;
  toolCall?: JobToolCallLike;
  outputLimitBytes?: number;
  task: (job: JobProgressSink) => unknown;
}
interface JobOutcomeLike {
  status: "completed" | "killed" | "failed";
  detail?: string;
  result?: string;
}
interface StartJobSuccess {
  ok: true;
  jobId: string;
  done: Promise<JobOutcomeLike>;
}
interface StartJobFailure {
  ok: false;
  reason: string;
}
type StartJobResult = StartJobSuccess | StartJobFailure;
declare class JobsAdapter {
  private readonly logger?;
  private readonly service;
  constructor(ctx: unknown, logger?: HostLogger | undefined);
  get available(): boolean;
  /**
   * 启动后台任务：同步返回 jobId 与完成 Promise；任务体在微任务启动，取消通过 AbortSignal 传播。
   * 宿主预检拒绝（无 controller/owner 不存活/达到上限）会回退为 {ok:false} 由调用方同步执行。
   */
  startTask(options: StartJobOptions): StartJobResult;
}
interface QueueWorker {
  /** 事件入队后调用：O(1) 标记，微任务内触发 drain 或提交受控任务。 */
  notify(owner?: string): void;
  /** 恢复过期租约（turn/end interrupted 时调用）。 */
  recover(nowMs?: number): Promise<number>;
  /** 卸载时停止定时器并等待在途 drain。 */
  stop(): Promise<void>;
}
interface SessionIntegrationDeps {
  version: string;
  config: AnicWikiConfig;
  logger: HostLogger;
  now: () => Date;
  emit: (event: ActivityEvent) => void;
  recall: RecallEngine;
  queue: CaptureQueue;
  queueStore?: QueueStore;
  worker?: QueueWorker;
  probe: HostProbeResult;
  degraded: () => string[];
  vaultAvailable: () => boolean;
  proposalCount: () => Promise<number>;
  saveSessionRecord?: (session: unknown, type: string, data: Record<string, unknown>) => Promise<boolean>;
}
interface PreStepPayload {
  messages?: unknown[];
  turn?: number;
  step?: number;
  sessionId?: string;
  session?: {
    id?: string;
  };
  agent?: {
    session?: {
      id?: string;
    };
  };
  signal?: AbortSignal;
  [k: string]: unknown;
}
interface PreStepDecision {
  kind: "reject" | "enter";
  messages?: unknown[];
  startsRequestSeries?: boolean;
  [k: string]: unknown;
}
declare class SessionIntegration {
  private readonly deps;
  private readonly seenTurns;
  private readonly capture;
  private enqueueChain;
  private recoverChain;
  private pendingRecords;
  private disposed;
  constructor(deps: SessionIntegrationDeps);
  private trackRecord;
  /** 等待已接收事件入队、租约恢复与会话记录写入完成（用于卸载/测试收尾）。 */
  flush(): Promise<void>;
  /** 卸载：停止接收新事件，并等待已排队微任务/写入完成。 */
  dispose(): Promise<void>;
  snapshotText(): string;
  statusSnapshot(): Promise<{
    tokens: number;
  }>;
  private markSeen;
  /** pre-step 瀑布回调：先 next()，失败/超时返回原决策。 */
  handlePreStep(payload: PreStepPayload, next: () => Promise<PreStepDecision>): Promise<PreStepDecision>;
  /** session/event 回调：兼容真实 (session, event) 与旧测试合成载荷；只折叠状态，turn/end 入队。 */
  handleSessionEvent(payload: unknown, second?: unknown): void;
  private scheduleRecover;
  /** 归一化事件回调参数：真实宿主是 (session, event)，兼容旧合成载荷 (eventWithSession)。 */
  private extractEvent;
  /** 串行执行：入队（原子写）后通知独立队列 worker；不在 session/event 回调内 drain。 */
  private enqueueAndNotify;
}
declare const ERROR_STAGES: readonly ["discover", "attribute", "constrain", "inject", "verify_close", "closed"];
type ErrorStage = (typeof ERROR_STAGES)[number];
type ErrorStatus = "open" | "closed";
interface ErrorBookEntry {
  errorId: string;
  errorType: string;
  pageId: string;
  detail: string;
  detailHash: string;
  stage: ErrorStage;
  constraint: string;
  status: ErrorStatus;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
}
interface ErrorBookOptions {
  guard: FileGuard;
  filePath: string;
}
declare class ErrorBookStore {
  private readonly options?;
  private entries;
  private loaded;
  private pending;
  private lastError;
  private persistChain;
  constructor(options?: ErrorBookOptions | undefined);
  /** 从 errorbook.json 恢复；损坏文件备份为 .corrupt-<ts> 后清空重建。 */
  load(nowIso?: string): Promise<void>;
  add(errorType: string, pageId: string, detail: string, nowIso: string): ErrorBookEntry;
  advance(errorId: string, to: ErrorStage, constraint: string | undefined, nowIso: string): ErrorBookEntry;
  /** 推进到最远合法阶段：为发现项写入约束并注入（lint fix 生成提案时使用）。 */
  openConstraint(errorId: string, constraint: string, nowIso: string): ErrorBookEntry;
  /** 复验通过：verify_close -> closed。 */
  close(errorId: string, nowIso: string): ErrorBookEntry;
  /** 复验通过：沿合法五阶段顺序推进至 verify_close 并关闭（已关闭条目直接返回）。 */
  resolve(errorId: string, constraint: string | undefined, nowIso: string): ErrorBookEntry;
  /** 等待所有排队中的持久化写入完成；写入失败时抛出最近一次错误。 */
  flush(): Promise<void>;
  private require;
  /** 超过上限时优先淘汰最旧的已关闭条目，仍超限则淘汰最旧条目。 */
  private trimToCap;
  private schedulePersist;
  private writeSnapshot;
  list(): ErrorBookEntry[];
  open(): ErrorBookEntry[];
  openCount(): number;
}
interface CompileEvidence {
  docId: string;
  chunkId: number;
  content: string;
  headingPath?: string;
  contentHash?: string;
}
interface ValidationIssue {
  errorType: "incomplete_page" | "dangling_link" | "malformed_ref" | "unseen_overwrite" | "index_inconsistent" | "stale_source";
  pageId: string;
  detail: string;
  errorId: string;
}
interface CompileInput {
  summary?: string;
  evidence?: CompileEvidence[];
  targetPageId?: string;
  title?: string;
  type?: PageRecord["type"];
  aliases?: string[];
  tags?: string[];
  relatedPageIds?: string[];
  /** 是否请求宿主 LLM 增强（默认 false；仅在 llmEnabled 且 llm 端口可用时生效）。 */
  useLlm?: boolean;
  /** 目标知识库；缺省保留现有页面归属，新页面取 defaultKbId；自动 slug 跨库冲突时追加 kbId 限定。 */
  kbId?: string;
  /** 适用性/版本治理字段；缺省沿用现有页面值。 */
  appliesTo?: AppliesTo;
  validFrom?: string;
  validUntil?: string;
  supersededBy?: string;
  /** 仅当调用方确认整份证据文档已替换时设置：豁免该文档旧来源引用的 unseen_overwrite 覆盖检查。 */
  allowReplaceSourcesOfDocId?: string;
}
interface CompileResult {
  ok: boolean;
  proposal?: ProposalRecord;
  validation: {
    ok: boolean;
    errors: ValidationIssue[];
  };
  relatedPageIds?: string[];
  degraded?: boolean;
  llmReason?: string;
  llmSuggestions?: DraftLlmSuggestion[];
}
interface CompileFromChunksInput extends Omit<CompileInput, "evidence"> {
  docId: string;
  chunkIds: number[];
  /** 证据文档已整体替换（如工作区事实基线更新）：豁免同文档旧来源引用检查。 */
  replaceDocumentSources?: boolean;
  wikiIndex: {
    getChunk: (docId: string, chunkId: number) => Promise<{
      content: string;
      contentHash: string;
      headingPath: string;
    } | undefined>;
  };
}
interface CompilerDeps {
  wiki: WikiStore;
  proposals: ProposalStore;
  errorBook?: ErrorBookStore;
  now: () => Date;
  idFactory: (prefix: string) => string;
  /** 可选证据索引：编译期校验来源存在性/内容哈希一致性（stale_source）。 */
  index?: Pick<LexicalIndex, "getChunk">;
  /** 可选宿主 LLM 增强端口（默认缺省 = 纯确定性编译）。 */
  llm?: LlmEnhancer;
  /** 配置门控 compilation.llm.enabled（默认 false）；函数形式用于 volatile 即时读取。 */
  llmEnabled?: boolean | (() => boolean);
  /** 新建页面的默认知识库（函数形式实时读取配置；非法/缺省按页面类型推断）。 */
  defaultKbId?: () => string;
}
declare class CompilerEngine {
  private readonly deps;
  constructor(deps: CompilerDeps);
  private llmEnabled;
  private sourceChecker;
  compile(input: CompileInput): Promise<CompileResult>;
  /** 读取索引中的证据片段并编译（供 awiki_compile 使用）。 */
  compileFromChunks(input: CompileFromChunksInput): Promise<CompileResult>;
}
declare const FEEDBACK_KINDS: readonly ["wrong", "missing", "stale", "misjudged"];
type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
interface FeedbackRecord {
  kind: FeedbackKind;
  targetId: string;
  noteHash: string;
  createdAt: string;
}
declare class GovernanceEngine {
  private readonly now;
  private readonly emit?;
  private records;
  constructor(now: () => Date, emit?: ((event: ActivityEvent) => void) | undefined);
  recordFeedback(kind: FeedbackKind, targetId: string, note?: string): FeedbackRecord;
  listFeedback(): FeedbackRecord[];
}
type ImportFormat = "auto" | "md" | "txt" | "json" | "yaml" | "docx" | "pdf";
interface ImportResult {
  docId: string;
  sourceName: string;
  chunks: number;
  indexed: boolean;
  sha256: string;
  outcome: "imported" | "replaced" | "unchanged";
  degraded: boolean;
  /** 文档所属知识库。 */
  kbId: string;
  /** 来源类型（file/web/workspace_scan/session_review）。 */
  sourceType: DocumentSourceType;
  /** 受控来源元数据（不含本地绝对路径与凭据）。 */
  sourceMeta: DocumentSourceMeta;
}
/** 已通过守卫与幂等/冲突检查、可执行（同步或后台）的导入计划。 */
interface PreparedImport {
  kind: "ready";
  format: Exclude<ImportFormat, "auto">;
  /** 文件为真实路径；网页为最终 URL；合成基线为 `workspace:<hash>`（不暴露本机路径）。 */
  realPath: string;
  sourceName: string;
  bytes: Uint8Array;
  sha256: string;
  docId: string;
  byteSize: number;
  existing: boolean;
  replace: boolean;
  kbId: string;
  sourceType: DocumentSourceType;
  sourceMeta: DocumentSourceMeta;
  /** 已预处理正文（网页 HTML→文本/工作区基线）；存在时 executeImport 不再走文件抽取。 */
  preprocessedText?: string;
}
type ImportPlan = {
  kind: "unchanged";
  result: ImportResult;
} | PreparedImport;
/** 宿主可选 ctx.web.fetch 的规范化结果（由 host 适配器包装异常）。 */
type WebFetchOutcome = {
  ok: true;
  url: string;
  statusCode: number;
  kind: "html" | "text";
  content: string;
  truncated: boolean;
} | {
  ok: false;
  reason: string;
  code?: string;
};
interface WebFetcher {
  fetch(url: string): Promise<WebFetchOutcome>;
}
interface WorkspaceBaseline {
  docId: string;
  sourceName: string;
  sourcePath: string;
  text: string;
  sourceMeta: DocumentSourceMeta;
  workspaceHash: string;
  scannedFiles: string[];
}
interface ImportServiceDeps {
  index: LexicalIndex;
  guard: FileGuard;
  config: AnicWikiConfig;
  now: () => Date;
  emit?: (event: ActivityEvent) => void;
  onImported?: (info: ImportResult, realPath: string) => Promise<void>;
  /** 可选二进制文档提取适配器（docx/pdf）；缺省/不可用 → AW_IMPORT_UNSUPPORTED。 */
  extractor?: DocumentExtractor;
  /** 宿主可选 web.fetch 适配器；缺省 → 网页导入 AW_IMPORT_UNSUPPORTED（不直接联网）。 */
  webFetch?: WebFetcher;
  /** 当前工作区根目录（工作区事实基线扫描用）；缺省 process.cwd()。 */
  workspaceDir?: string;
}
declare class ImportService {
  private readonly deps;
  private version;
  constructor(deps: ImportServiceDeps);
  get indexVersion(): number;
  /** 阶段一：格式/路径/大小/哈希幂等与冲突检查；返回 unchanged 或可执行计划（不写索引）。 */
  planImport(input: {
    path: string;
    format?: ImportFormat;
    replace?: boolean;
    kbId?: string;
    /** 本次调用的工作区根（优先于 deps.workspaceDir / process.cwd）；相对路径按此解析。 */
    workspaceDir?: string;
  }): Promise<ImportPlan>;
  /** 网页导入计划（实现委托 import-plans，保持单文件 ≤400 行）。 */
  planUrlImport(input: {
    url: string;
    replace?: boolean;
    kbId?: string;
  }): Promise<ImportPlan>;
  /** 合成文本导入计划（工作区事实基线等）。 */
  planSyntheticImport(input: {
    docId: string;
    sourceName: string;
    sourcePath: string;
    sourceType: DocumentSourceType;
    sourceMeta: DocumentSourceMeta;
    text: string;
    kbId?: string;
    replace?: boolean;
  }): Promise<ImportPlan>;
  /** 扫描当前工作区生成 workspace_scan 事实基线证据计划（默认落 project 库，仍走正常编译审批）。 */
  planWorkspaceBaseline(options?: {
    workspaceDir?: string;
  }): Promise<{
    plan: ImportPlan;
    baseline: WorkspaceBaseline;
  }>;
  /** 只读探测当前工作区基线（不导入、不抛错；无可用工作区或扫描失败返回 undefined）。 */
  peekWorkspaceBaseline(workspaceDir?: string): Promise<WorkspaceBaseline | undefined>;
  private extendedCtx;
  /** 阶段二：抽取/分块/单事务写入索引/raw 指针/事件；可在后台任务中执行。 */
  executeImport(plan: PreparedImport): Promise<ImportResult>;
  private extractDocumentText;
  importDocument(input: {
    path: string;
    format?: ImportFormat;
    replace?: boolean;
    kbId?: string;
    workspaceDir?: string;
  }): Promise<ImportResult>;
  importUrl(input: {
    url: string;
    replace?: boolean;
    kbId?: string;
  }): Promise<ImportResult>;
  private emit;
}
type ReviewConfidence = "low" | "medium" | "high";
interface ReviewCandidate {
  candidateId: string;
  problem: string;
  solution: string;
  applicability: AppliesTo;
  confidence: ReviewConfidence;
  /** 去重、排序后的会话 ID 哈希（≥2）。 */
  evidenceSessionIds: string[];
  similarity: number;
  sessionCount: number;
}
interface ReviewRejected {
  reason: string;
  sessionCount: number;
}
type ReviewSuggestionAction = "NEW" | "MERGE" | "UPDATE" | "IGNORE";
interface SessionReviewItem {
  candidate: ReviewCandidate;
  proposal: ProposalRecord;
  suggestion: ReviewSuggestionAction;
  relatedPageIds: string[];
  suggestionDetail: string;
}
interface SessionReviewSkipped {
  candidateId: string;
  pageId: string;
  suggestion: ReviewSuggestionAction;
  reason: string;
  detail: string;
}
interface SessionReviewResult {
  available: boolean;
  degradedReasons: string[];
  sessionWindow: number;
  /** 是否按当前会话工作区限定复盘范围（宿主缺少 cwd 时 false，保持全量兼容）。 */
  workspaceScoped: boolean;
  /** 因 header.cwd 与当前会话工作区不一致而排除的已结束会话数。 */
  sessionsExcludedByWorkspace: number;
  sessionsScanned: number;
  sessionsUsed: number;
  turnsConsidered: number;
  items: SessionReviewItem[];
  skipped: SessionReviewSkipped[];
  rejected: ReviewRejected[];
  rejectedTotal: number;
}
interface SessionReviewRunner {
  generate(opts?: {
    sessionWindow?: number;
    maxCandidates?: number;
    /** 当前会话工作区根；仅排除声明了不同 header.cwd 的会话，缺 cwd 的历史会话保留兼容。 */
    workspaceDir?: string;
  }): Promise<SessionReviewResult>;
}
interface WorkspaceRootResolution {
  dir: string;
  source: "session" | "default";
}
interface PublishResult {
  status: "committed" | "denied" | "pending" | "unavailable";
  proposalId: string;
  pageId: string;
  sha256?: string;
  detail?: string;
}
interface ToolRuntime {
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
  publishProposal: (proposal: ProposalRecord, hostExec?: unknown) => Promise<PublishResult>;
}
interface RuntimeHandle {
  version: string;
  config: AnicWikiConfig;
  paths: RuntimePaths;
  runtime: ToolRuntime;
  session: SessionIntegration;
  disposers: Array<() => void>;
  dispose: () => Promise<void>;
}
export declare const name = "dsh-anic-wiki";
export declare const inject: string[];
export declare function apply(ctx: unknown, config?: unknown): Promise<(() => Promise<void>) | undefined>;
export declare function getRuntime(ctx: unknown): RuntimeHandle | undefined;
export { Config };