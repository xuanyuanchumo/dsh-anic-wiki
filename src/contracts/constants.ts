/**
 * 全插件共享常量（SSOT）。
 * 职责：命名、默认值、上限与默认路径；不含逻辑。
 * 边界：零 Node/DOM 依赖（L0），可被 Host 与 Client 共享。
 * 失败模式：N/A（纯常量）。
 * 质量属性：MNT-01、PERF-01、SEC-02。
 */
export const PLUGIN_ID = "dsh-anic-wiki";
/**
 * 日志/观测作用域前缀。
 * 注意：这不是插件注册名 —— 包名与 `name` 导出的唯一真相源是 `src/version.ts` 的 PLUGIN_NAME。
 * 历史上此处也曾叫 PLUGIN_NAME 且值为 "anic-wiki"（与 version.ts 的 "dsh-anic-wiki" 同名异值），
 * 极易误 import，故显式改名区分。
 */
export const LOG_SCOPE = "anic-wiki";
export const TOOL_PREFIX = "awiki_";
export const ROUTE_PREFIX = "/api/anic-wiki";
export const RECALL_SOURCE_KIND = "plugin:anic-wiki/recall";
export const HOME_ENV = "ANIC_WIKI_HOME";
/** 系统提示词上下文段的注册名与序号（唯一真相源；宿主对重名注册 fail-loud）。PROMPT-01。 */
export const PROMPT_CONTEXT_NAME = "anic-wiki-kb-digest";
export const PROMPT_CONTEXT_ORDER = 95;

export const CHUNK_MAX_CHARS = 1200;
export const CHUNK_MIN_CHARS = 400;
export const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
export const ASYNC_IMPORT_THRESHOLD_BYTES = 2 * 1024 * 1024;
export const MAX_PAGE_BYTES = 256 * 1024;
export const MAX_QUERY_CHARS = 500;
export const MAX_READ_CHARS = 2400;
export const DEFAULT_READ_CHARS = 1200;
export const MAX_SNIPPET_CHARS = 400;
export const MAX_SUMMARY_CHARS = 300;
export const TOOL_OUTPUT_MAX_BYTES = 32 * 1024;
export const QUEUE_MAX = 100;
export const QUEUE_MAX_ATTEMPTS = 3;
export const PROPOSAL_MAX = 50;
export const PROPOSAL_TTL_DAYS = 7;
export const CAPTURE_USER_MAX = 800;
export const CAPTURE_ASSISTANT_MAX = 2400;
export const CAPTURE_TOTAL_BYTES = 4096;
export const RRF_K = 60;
export const RRF_WEIGHTS = { keyword: 1.0, graph: 0.8, temporal: 0.5, evidence: 0.6 } as const;
export const RRF_MAX = 2.9 / 61;
export const GRAPH_DEPTH = 2;
export const GRAPH_ALPHA = 0.5;
export const TEMPORAL_DAYS = 7;
export const PAGE_FIELD_WEIGHTS = { title: 8, alias: 6, tag: 4, summary: 2, body: 1 } as const;
export const DEFAULT_BUDGET = { max: 1200, evidenceMax: 720, wikiMax: 480 } as const;
export const DEFAULT_DEADLINE_MS = 40;
export const DEFAULT_RECALL_TOP_K = 5;
export const DEFAULT_WIKI_TOP_K = 3;
export const DEFAULT_SNAPSHOT_MAX_TOKENS = 300;
export const OBS_DAILY_MAX_BYTES = 512 * 1024;
export const OBS_EVENT_MAX_BYTES = 1024;
export const OBS_RETENTION_DAYS = 30;
export const UI_MAX_SEARCH_RESULTS = 10;
export const UI_MAX_RECALL_TRACES = 10;
export const UI_MAX_PROPOSALS = 50;
export const UI_REFRESH_INTERVAL_MS = 5000;
export const UI_MIN_REFRESH_INTERVAL_MS = 500;
export const UI_MAX_REFRESH_INTERVAL_MS = 60_000;
export const CORE_LINE_COVERAGE_MIN = 90;
export const CORE_FUNCTION_COVERAGE_MIN = 85;
/**
 * 客户端产物体积预算（单一真相源）。
 * scripts/check-build.mjs 直接从本文件解析这两个值，禁止在脚本里另写一份；
 * 文档（README / 详细设计）引用同一数值。变更时必须同步 docs 并说明原因。
 * 历史：v0.3.0 起 176→200 KiB(raw)/50 KiB(gzip)；v0.9.0 提案/召回详情+编译预览+知识包管理 UI
 *   后实际门禁放宽到 256/64 KiB，但本文件未同步 → 长期双源漂移（本次 ANIC-69 修正）。
 * v0.12.0 第十一轮重校准：256/64→320/80 KiB。依据（第 10 轮产物实测 257,634 B / gzip 65,181 B）：
 *   客户端已是 8 页签 + 3 宿主入口的完整工作台（源图 91 模块、80+ 文件，最大单模块 ≤17 KiB 未压缩），
 *   无单点可裁剪热点；原预算使用率 98.3%/99.5% 使任何一行客户端改动都会触顶。
 *   新预算下使用率约 78.6%/79.6%，保留 ≥15% 余量；调整须保证使用率 ≤85% 并同步文档。
 * PERF-05。
 */
export const CLIENT_BUNDLE_MAX_BYTES = 320 * 1024;
export const CLIENT_BUNDLE_MAX_GZIP_BYTES = 80 * 1024;
/** 产物占预算的告警阈值：超过即输出预警（不失败），防止余量被悄悄耗尽。PERF-05。 */
export const CLIENT_BUNDLE_WARN_RATIO = 0.9;
/** 单个工具 schema 的 token 预算；scripts/measure-schemas.mjs 从本文件解析。 */
export const TOOL_SCHEMA_BUDGET_TOKENS = 1600;
export const CHRONICLE_DIR = "chronicle/daily";
export const PROPOSALS_DIR = ".proposals";
export const ERRORBOOK_DIR = ".errorbook";
export const ERRORBOOK_MAX = 200;
export const RAW_DIR = "raw";
export const AW_REPO_SCHEMA_VERSION = 1;
export const PACK_SCHEMA_VERSION = 1;
export const VECTOR_CACHE_SCHEMA_VERSION = 1;
export const STORAGE_REPO_KIND = "anic-wiki-knowledge";
export const PACK_MAX_ENTRIES = 64;
export const PACK_MAX_BYTES = 32 * 1024 * 1024;
export const PACK_ENTRY_MAX_BYTES = 1024 * 1024;
export const BACKUP_SCHEMA_VERSION = 1;
export const BACKUP_MAX_FILES = 5000;
export const BACKUP_MAX_BYTES = 128 * 1024 * 1024;
export const STORAGE_HEALTH_MAX_SCAN = 2000;
