/**
 * 全插件共享常量（SSOT）。
 * 职责：命名、默认值、上限与默认路径；不含逻辑。
 * 边界：零 Node/DOM 依赖（L0），可被 Host 与 Client 共享。
 * 失败模式：N/A（纯常量）。
 * 质量属性：MNT-01、PERF-01、SEC-02。
 */
export const PLUGIN_ID = "dsh-anic-wiki";
export const PLUGIN_NAME = "anic-wiki";
export const PLUGIN_VERSION = "0.5.0";
export const TOOL_PREFIX = "awiki_";
export const ROUTE_PREFIX = "/api/anic-wiki";
export const RECALL_SOURCE_KIND = "plugin:anic-wiki/recall";
export const HOME_ENV = "ANIC_WIKI_HOME";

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
// 7 页签工作台 + 学习阅读器/Markdown/学习辅助（v0.3.0）后 raw 预算 176→200 KiB；gzip 仍 ≤50 KiB（PERF-05）。
export const CLIENT_BUNDLE_MAX_BYTES = 200 * 1024;
export const CLIENT_BUNDLE_MAX_GZIP_BYTES = 50 * 1024;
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
