/**
 * 配置 Schema 与 fail-soft 规范化（配置键 SSOT）。
 * 职责：Schemastery Config（storage 顶层 volatile + 其余运行期叶子 volatile）+ normalizeConfig 非法值回默认。
 * 边界：不读环境变量（路径解析在 host 层）；不访问文件系统。
 * 失败模式：Schema 构建失败降级为空 schema；非法输入回默认并记入 degraded。
 * 质量属性：MNT-01、COMPAT-02、SEC-02。
 */
import Schema from "@deepseek-ai/schemastery";
import type { AnicWikiConfig } from "./contracts/config";
import { DEFAULT_KB_ID } from "./shared/knowledge-bases";
import { DEFAULT_STORAGE_CONFIG } from "./shared/storage-config";
import {
  DEFAULT_BUDGET,
  DEFAULT_DEADLINE_MS,
  DEFAULT_SNAPSHOT_MAX_TOKENS,
  MAX_SOURCE_BYTES,
  OBS_RETENTION_DAYS,
  PROPOSAL_MAX,
  PROPOSAL_TTL_DAYS,
  ROUTE_PREFIX,
  UI_MAX_SEARCH_RESULTS,
  UI_REFRESH_INTERVAL_MS,
} from "./contracts/constants";

export type { AnicWikiConfig } from "./contracts/config";

export const DEFAULT_CONFIG: AnicWikiConfig = {
  storage: DEFAULT_STORAGE_CONFIG,
  evidence: { maxSourceBytes: MAX_SOURCE_BYTES, vector: { enabled: false } },
  model: { mode: "inherit", provider: "", model: "", reasoningEffort: "" },
  knowledgeBases: { defaultWrite: DEFAULT_KB_ID, recallScope: [], custom: [] },
  compilation: { autoCapture: { mode: "proposal" }, llm: { enabled: false } },
  recall: {
    enabled: true,
    route: "auto",
    deadlineMs: DEFAULT_DEADLINE_MS,
    maxTokens: DEFAULT_BUDGET.max,
    evidenceMaxTokens: DEFAULT_BUDGET.evidenceMax,
    wikiMaxTokens: DEFAULT_BUDGET.wikiMax,
    topK: 5,
    wikiTopK: 3,
    snapshotMaxTokens: DEFAULT_SNAPSHOT_MAX_TOKENS,
  },
  governance: {
    approvalRequired: true,
    proposalRetentionDays: PROPOSAL_TTL_DAYS,
    proposalMaxCount: PROPOSAL_MAX,
  },
  observability: { enabled: true, retentionDays: OBS_RETENTION_DAYS },
  audit: { sessionRecords: true },
  ui: {
    enabled: true,
    routePrefix: ROUTE_PREFIX,
    maxSearchResults: UI_MAX_SEARCH_RESULTS,
    refreshIntervalMs: UI_REFRESH_INTERVAL_MS,
  },
  compat: { legacyToolNames: false },
};

function buildSchema(): unknown {
  return Schema.object({
    storage: Schema.object({
      mode: Schema.union(["local", "git"])
        .default("local")
        .description("存储形态：local 本地目录（默认）/ git 本地仓库"),
      dataRoot: Schema.string()
        .default("")
        .description("数据根目录；留空沿用 ANIC_WIKI_HOME 或 <DSH_HOME>/anic-wiki"),
      snapshotPolicy: Schema.union(["portable", "pages_only"])
        .default("portable")
        .description("证据快照策略：portable 写可移植快照 / pages_only 仅元数据"),
      derivedDir: Schema.string()
        .default("")
        .description("派生目录（证据库/向量缓存）；git 模式缺省 <dataRoot>/derived"),
      git: Schema.object({
        localDir: Schema.string()
          .default("")
          .description("本地 git 知识根；缺省 <dataRoot>/knowledge"),
        branch: Schema.string().default("main").description("受管分支名"),
        autoInit: Schema.boolean().default(true).description("空目录自动 git init 与写入协议清单"),
        commitStrategy: Schema.union(["onApproval", "manual"])
          .default("onApproval")
          .description("审批通过后自动提交受管路径，或仅手动提交"),
        remote: Schema.object({
          enabled: Schema.boolean().default(false).description("启用用户自有 GitHub 私有远端同步"),
          url: Schema.string().default("").description("GitHub 仓库地址（https 或 SSH，不含凭据）"),
          syncMode: Schema.union(["manual", "onStartup", "afterCommit"])
            .default("manual")
            .description("远端同步时机；默认手动"),
          retry: Schema.object({
            max: Schema.number().default(3).description("同步失败重试次数（0–10）"),
            backoffMs: Schema.number().default(500).description("重试退避毫秒（100–60000）"),
          }).default({}),
        }).default({}),
      }).default({}),
      packs: Schema.array(
        Schema.object({
          id: Schema.string().description("知识包 ID（小写 kebab/点号）"),
          source: Schema.union(["local-dir", "git", "release-asset"]).description("知识包来源"),
          ref: Schema.string().description("本地目录、tar.gz 路径或 GitHub 仓库 URL"),
          version: Schema.string().default("").description("可选固定版本（git tag/分支）"),
          enabled: Schema.boolean().default(true).description("是否启用导入"),
        }),
      )
        .default([])
        .description("外部 starter/自定义知识包（最多 16 个）"),
    })
      .default({})
      .volatile(),
    evidence: Schema.object({
      maxSourceBytes: Schema.number()
        .default(MAX_SOURCE_BYTES)
        .volatile()
        .description("单文档导入上限（字节）"),
      vector: Schema.object({
        enabled: Schema.boolean()
          .default(false)
          .volatile()
          .description(
            "启用可选向量 lane（内置本地哈希 embedding，离线无网络；mode=hybrid 亦启用）",
          ),
      }).default({}),
    }).default({}),
    model: Schema.object({
      mode: Schema.union(["inherit", "custom"])
        .default("inherit")
        .volatile()
        .description(
          "模型来源：inherit 跟随宿主默认模型（只读引用）；custom 使用本项目独立配置，不改变宿主默认模型",
        ),
      provider: Schema.string()
        .default("")
        .volatile()
        .description("自定义模型的提供方路由（mode=custom 时必填，如 deepseek-account）"),
      model: Schema.string()
        .default("")
        .volatile()
        .description("自定义模型 ID（mode=custom 时必填）"),
      reasoningEffort: Schema.string()
        .default("")
        .volatile()
        .description("自定义模型的推理强度（可选；留空沿用提供方默认）"),
    }).default({}),
    knowledgeBases: Schema.object({
      defaultWrite: Schema.string()
        .default(DEFAULT_KB_ID)
        .description("默认写入知识库 ID（general/experience/project 或自定义）"),
      recallScope: Schema.array(Schema.string())
        .default([])
        .description("逐轮召回知识库范围；空数组表示全部"),
      custom: Schema.array(
        Schema.object({
          id: Schema.string().description("自定义知识库 ID（kebab-case）"),
          label: Schema.string().description("展示名称"),
          description: Schema.string().default("").description("用途说明"),
          captureMode: Schema.union(["off", "proposal"])
            .default("proposal")
            .description("自动捕获模式"),
        }),
      )
        .default([])
        .description("可扩展知识库（最多 16 个）"),
    })
      .default({})
      .volatile(),
    compilation: Schema.object({
      autoCapture: Schema.object({
        mode: Schema.union(["off", "proposal"])
          .default("proposal")
          .volatile()
          .description("自动捕获模式"),
      }).default({}),
      llm: Schema.object({
        enabled: Schema.boolean().default(false).volatile().description("启用宿主 LLM 增强编译"),
      }).default({}),
    }).default({}),
    recall: Schema.object({
      enabled: Schema.boolean().default(true).volatile().description("启用逐轮自动召回"),
      route: Schema.union(["auto", "evidence", "wiki", "both"])
        .default("auto")
        .volatile()
        .description("召回路由"),
      deadlineMs: Schema.number()
        .default(DEFAULT_DEADLINE_MS)
        .volatile()
        .description("pre-step 硬截止毫秒"),
      maxTokens: Schema.number()
        .default(DEFAULT_BUDGET.max)
        .volatile()
        .description("单轮注入总预算"),
      evidenceMaxTokens: Schema.number()
        .default(DEFAULT_BUDGET.evidenceMax)
        .volatile()
        .description("证据预算"),
      wikiMaxTokens: Schema.number()
        .default(DEFAULT_BUDGET.wikiMax)
        .volatile()
        .description("Wiki 预算"),
      topK: Schema.number().default(5).volatile().description("证据候选条数"),
      wikiTopK: Schema.number().default(3).volatile().description("Wiki 候选条数"),
      snapshotMaxTokens: Schema.number()
        .default(DEFAULT_SNAPSHOT_MAX_TOKENS)
        .volatile()
        .description("慢快照预算"),
    }).default({}),
    governance: Schema.object({
      approvalRequired: Schema.boolean()
        .default(true)
        .volatile()
        .description("Vault 写入必须审批；设为 false 会被拒绝并降级为 true"),
      proposalRetentionDays: Schema.number()
        .default(PROPOSAL_TTL_DAYS)
        .volatile()
        .description("提案留存天数（默认 7）"),
      proposalMaxCount: Schema.number()
        .default(PROPOSAL_MAX)
        .volatile()
        .description("提案数量上限（默认 50）"),
    }).default({}),
    observability: Schema.object({
      enabled: Schema.boolean().default(true).volatile().description("本地观测事件与统计"),
      retentionDays: Schema.number().default(OBS_RETENTION_DAYS).volatile().description("留存天数"),
    }).default({}),
    audit: Schema.object({
      sessionRecords: Schema.boolean().default(true).volatile().description("写会话插件记录"),
    }).default({}),
    ui: Schema.object({
      enabled: Schema.boolean().default(true).description("注册只读工作台路由"),
      routePrefix: Schema.string().default(ROUTE_PREFIX).description("只读 API 前缀"),
      maxSearchResults: Schema.number()
        .default(UI_MAX_SEARCH_RESULTS)
        .step(1)
        .description("UI 检索上限（1–10）"),
      refreshIntervalMs: Schema.number()
        .default(UI_REFRESH_INTERVAL_MS)
        .step(1)
        .description("UI 刷新间隔（0 禁用，或 500–60000 ms）"),
    })
      .default({})
      .volatile(),
    compat: Schema.object({
      legacyToolNames: Schema.boolean().default(false).description("注册旧工具名别名（重载生效）"),
    }).default({}),
  });
}

let schemaDegraded = false;
let Config: unknown;
try {
  Config = buildSchema();
} catch {
  schemaDegraded = true;
  try {
    Config = Schema.object({});
  } catch {
    Config = {};
  }
}
export { Config };

export function schemaState(): { degraded: boolean } {
  return { degraded: schemaDegraded };
}

export { createLiveConfig, normalizeConfig, type LiveConfig } from "./config-normalize";
