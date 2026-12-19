# Changelog

All notable changes to `dsh-anic-wiki` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [未发布]

### Added

- 2026-12-19 全量审计加固与官方客户端契约升级：
  - 客户端官方稳定契约：`src/client/options.ts` 新增 `ClientViewOptionsObservable/Source` 与 `createClientViewOptionsSource(config)`（懒订阅、值不变返回同一冻结 snapshot 且不通知、字段比较 `prefix/refreshIntervalMs/maxSearchResults`、listener 异常隔离、最后订阅自动停止、`dispose` 幂等且之后 no-op）；`src/client/index.tsx` 改为稳定模块级导出组件 `AnicWikiSlotView`（不接触 ctx、不直接 `useSyncExternalStore`），entry 增加 `inject: () => ({ hooks: { viewOptions: source } })` 交由宿主渲染器绑定 `useViewOptions(selector)`，无 hook 旧宿主回落默认选项；包装宿主 disposer 确保释放 source。
  - 模块拆分：`src/contracts/config.ts`（`AnicWikiConfig` 类型）、`src/config-normalize.ts`（`normalizeConfig`/`createLiveConfig`）、`src/engines/compiler-validation.ts`（`PAGE_TYPES`/`renderPageMarkdown`/`validatePageDraft`）、`src/engines/evidence-search.ts`（词法/向量混合检索与降级回退）、`src/engines/wiki-search.ts`（四路 RRF + `total`）；`src/config.ts`/`src/engines/compiler.ts` 保留兼容重导出并保持 ≤400 行门禁。
  - 新增测试 `tests/unit/hardening-stores.test.ts`（6 项：FileGuard junction/字节上限、VaultFsStore 旧布局与自定义 index/未知 frontmatter/并发、ProposalStore 过期与配额、QueueStore 终态档位与活跃上限、Observability 清理回放与 dispose、StatsStore 规范化）与 `tests/unit/hardening-engines.test.ts`（8 项：配置别名/降级、证据 hybrid/lexical/auto 与 vector 回退、Embedding lane 缓存、Wiki RRF、recall 路由热切换、编译 `@hash16` stale、捕获字节预算、Web 跨站 Origin）；`tests/client/workbench.test.tsx`（7 项）与 `tests/client/workbench-features.test.tsx`（10 项）改用 `SlotHost` 验证 entry `inject` hooks 与 source 语义。
  - 文档集同步：总体架构配置表、数据与存储设计、数学模型与算法规格、核心算法与工具设计、宿主集成与契约设计、需求 FR-28/UC-13、开发指南、测试计划与冒烟记录、README/文档中心均按真实实现回写。
- 2026-12-19 真实 DSH 客户端契约与工作台增强：`src/client/index.tsx` 改为 Cordis 命名导出 `apply/inject`（`inject=["slots"]`）+ `ctx.slots.inject("conversation.view", () => ctx.slots.register(entry, View))` 两参数注册（`id="anic-wiki"`、`order=60`、中文标签「Anic Wiki/知识库」），`package.json#dsh.client.inject` 修正为 `@deepseek-ai/dsh-client-ui-conversation`/`@deepseek-ai/dsh-client-ui-renderer`；保留 legacy `activate/deactivate` 仅服务非 DSH 宿主/旧测试。
- 工作台四视图业务完善（`src/client/workbench.tsx` + `src/client/views/*`）：可见性感知轮询、手动刷新与后台轮询分离、AbortController 取消过期请求、切页懒加载防循环；搜索上限选择（默认 10，统一 `UI_MAX_SEARCH_RESULTS=10`）、500 字符本地校验、`[kb:doc#chunk]` 引用复制、关键词 `<mark>` 高亮；召回 5/10 条与路由筛选、`droppedPlanes` 丢弃 ID 展开、token 明细/延迟；提案 20/50 条与状态/类型筛选、来源 chips、截断/降级提示；健康告警、503/错误重试、保留旧状态；键盘与 ARIA 页签（roving tabIndex/Arrow/Home/End）、`--dsw-alias-*` 主题变量、`prefers-reduced-motion`；保持严格只读，无写入/审批/删除按钮。
- 客户端配置同步与路由热迁移：顶层 `ui` 配置改为 `.volatile()` 对象（DSH 只投影顶层 volatile 字段到浏览器同步配置）；`src/client/options.ts` 新增 `unwrapConfigValue`/`watchClientViewOptions`（`.get()/.subscribe`），视图组件随配置引用热更新；新增 `src/host/ui-routes-mount.ts` 监听 `loader/volatile-update` 在 `routePrefix` 变化时释放旧路由并按新前缀重挂（`ui.enabled` 仍动态 404/200）。
- 宿主版本探测补齐：`src/host/session-records.ts` 的 `hostVersion(ctx)` 在公开 `hostInfo/app/dsh` 服务之外，增加只读 `pluginPackages.resolution.entries`（`@deepseek-ai/dsh-app-boot`/`@deepseek-ai/dsh`/`@deepseek-ai/dsh-desktop-host`/`@deepseek-ai/dsh-cli`/`dsh`）与 `packageOf(name, ctx.baseUrl)` 回退（带 semver 形校验与全链路 fail-soft）；`tests/unit/session-records-probe.test.ts` 新增断言，真实 DSH 0.3.0-rc.4 沙箱页面 `host.version` 由 `unknown` 变为 `0.3.0-rc.4`。
- 纯 Node DOCX 内置回退提取：新增 `src/adapters/docx-builtin.ts`（ZIP 中央目录、stored/Deflate、`node:zlib.inflateRawSync` 32 MiB/4096 项上限、WordprocessingML `w:t/w:tab/w:br` 与实体解码、折叠空行）；`DocumentExtractor.canExtract(format)` 与 `ImportService` 接线，无 `ctx.subprocess` 或 pandoc/textutil 缺失时自动回退 `tool:"builtin-docx"`，PDF 仍依赖 `pdftotext` 并诚实返回 `AW_IMPORT_UNSUPPORTED`。
- 新增测试：`tests/client/workbench-features.test.tsx`（10 项）、`tests/unit/css-scope.test.ts`（2 项）、`tests/unit/docx-builtin.test.ts`（4 项）；`tests/client/workbench.test.tsx` 扩为 7 项（真实 `slots.inject`/两参数 `register`、配置前缀、legacy activate），`tests/contract/ui-api.test.ts` 收紧严格 DTO guards，`tests/unit/client-bundle.test.ts`/`tests/integration/runtime.test.ts`/`tests/integration/live-settings.test.ts` 补客户端契约、`q_too_long` 与 routePrefix 热迁移断言。
- FR-24 后台任务链路：新增 `ctx.get("jobs")` 适配器（`owner`/`toolCall` 绑定、进度/日志/取消/终态映射与失败回退）；`awiki_import` 对 >2 MiB 文件返回 `jobId` 后台导入，`/awiki-reindex` 后台重建索引；jobs 不可用时同步回退并标 `degraded:jobs`。
- 捕获队列 worker 抽离为 `startQueueWorker`：`session/event` 串行入队后仅通知 worker，jobs 可用时挂受控任务，否则微任务 drain + `unref` 定时轮询恢复；卸载时等待在途任务。
- `ImportService` 拆分为 `planImport`/`executeImport` 两阶段，供同步与后台任务共用幂等/冲突检查。
- 宿主 LLM 复用（不内置 API Key）：新增 `src/host/llm-adapter.ts` 与 `src/engines/compiler-llm.ts`，经宿主 `ctx.get("llm").stream` 与 `ctx.get("agentDefaultModel").currentSelection()` 的默认 provider/model 执行编译润色与审稿（`compilation.llm.enabled` 与 `awiki_compile.useLlm` 双门控）；输入以 `<untrusted-data>` 边界包裹并转义伪造闭合标签，要求严格 JSON（`{summary, facts}` 且 `facts` 等长并按位回填 `[docId#chunkId]`；审稿 `{contentIssues, consistencyIssues}` 每类 ≤4 条、净化截断 240 字符），任何端口缺失、无模型、超时、流异常或非法输出整体回退确定性结果并标 `degraded:true` + `data.llmReason`；审稿建议去重写入 Error Book 且不阻断确定性通过（`data.llmSuggestions`）。
- WP-09 可选适配器：新增 `src/adapters/extract-subprocess.ts`（经宿主 `ctx.get("subprocess").spawn` 以显式 argv/无 shell 尝试 `pandoc`→`textutil` 提取 docx、`pdftotext -layout`→`pdftotext` 提取 pdf，15 s 超时、20 MiB 输出上限，失败/不可用/空输出映射 `AW_IMPORT_UNSUPPORTED`；`awiki_import` 的 format 放行 `docx`/`pdf`）、`src/adapters/none-vector-lane.ts` 与注入式 `src/adapters/embedding-lane.ts`（余弦检索、片段缓存、`minScore`/`maxChunks`、错误隔离；宿主暂无 embedding 端口，未接 runtime）。
- CJK 短查询优化（Q6）：新增 `fixtures/queries/zh-short.json`（20 条 1–2 字中文查询及期望 Top1）与 `tests/unit/short-query.test.ts`（4 项）；`MemoryLexicalIndex` 对 <3 码点查询或倒排 0 结果走与 SQLite LIKE 相同 `likeScore` 公式/排序的 `searchLikeFallback`（修复单字落在多字词内时内存索引空命中）；`SqliteFts5Index.searchLike` 移除 2000 行预截断；`tests/bench/recall.test.ts` / `scripts/bench-recall.mjs` 增加 `shortSearchP95Ms` 指标（10k chunks 2 字短查询 P95 7.301 ms，阈值 ≤80 ms）。
- `host-probe` 能力探测从 10 项增至 12 项，新增 `llm`（`ctx.get("llm")?.stream`）与 `subprocess`（`ctx.get("subprocess")?.spawn`）；`awiki_status` 的 `host.caps.total` 变为 12。
- DSH `0.3.0-rc.4` Settings/volatile 契约适配：`configureSettings` 按真实签名调用 `settings.configure({ auto: true })`；`config.ts` 解包 Schemastery volatile 引用（`.get()`）并新增 `createLiveConfig` 逐次读取最新值；新增 `src/host/observability-runtime.ts` 按 `observability.enabled` 实时启停观测并清理目录；`CompilerEngine` 支持函数式 `llmEnabled` 门控；只读 Web 路由按 `ui.enabled` 实时返回 404/200；新增 `tests/unit/host-settings.test.ts` 与 `tests/integration/live-settings.test.ts`（真实 `Config(undefined)` 引用写回、设置页无降级、观测/UI 翻转即时生效）。

- DSH `0.3.0-rc.4` 真实宿主契约修复：`makeTool` 输出补齐 `output.render`（紧凑 `text` + 失败修复建议）并把全部参数 Schema 收敛到 DSH 受支持子集（单字符串 `type`、移除 `minLength/maxLength/minimum/maximum/maxItems`，范围留在描述与运行期校验）；`awiki_status` 与 `StatusDto` 新增 `tools: {registered, failed}`，注册失败记 `degraded:tools`；新增 `src/host/session-capture.ts` 折叠真实 `(session, event)` 事件流（`agent/inbox/spliced` messageId→session 映射、跳过 recall 注入、`tool/call` 识别 memory save、`turn/end.reason.kind`、`aborted` 恢复并兼容 `interrupted`），pre-step 适配无 session 载荷并注入真实形状 `{id, role:'user', content:[{type:'text',text}], source}`；审批适配器透传工具 `exec` 的 `agent/toolName/callId/signal` 并映射 `allowed-once/rejected/cancelled/unavailable`；`session-records` 移除实验包动态导入、仅在宿主显式写入接缝时写入并修正 seq=0 判定，`host-probe.sessionRecords` 改为显式接缝探测；`ui.routePrefix` 贯通处理器与路由注册。新增 `tests/unit/{tool-output-contract,session-capture,host-approval,session-records-probe}.test.ts` 与 `tests/integration/host-real-contract.test.ts`；隔离 `sb-web` 真实沙箱复验 `tools={registered:10,failed:0}`、`caps=11/12`（仅 `sessionRecords` 缺失）、`degraded=[]`、`backend=sqlite-fts5`、stderr 为空。

### Changed

- 2026-12-19 GitHub 安装验证基线：隔离 `DSH_HOME` 无 `allowBuilds` 安装 `github:xuanyuanchumo/dsh-anic-wiki#0e91eda` 成功（25.3s，tarball 598 KiB，无 `prepack$`）；残留 `set this to true or false` 占位行的 profile 同样安装成功；真实启动 + 无头 Chrome 复验 `__DSH_BOOT__.entries`（`error:""`）、四视图与 `/api/anic-wiki/{status,recall,proposals,search}` 全 200、`ERRORS=[]`、`caps=11/12`、`tools=10/0`、`backend=sqlite-fts5`；`pnpm run verify` 17 门禁全绿（`vp check` 161 文件 0 告警），`pnpm run smoke:git-install` 通过（详见 `docs/05-测试/宿主冒烟记录.md` §2.5）。
- 默认测试基线更新为 29 个测试文件 142 项通过 + 基准 1 项跳过（共 30 文件 / 143 项）；All files 覆盖 95.33/85.22/98.95/97.37；DSH 自带 Node `v24.22.3` 下 `pnpm run build`、`check-build` 与 17 道门禁全绿；真实隔离 `sb-web` 沙箱复验 `caps=11/12`、`tools=10/0`、`host.degraded=[]`、`degraded=[]`、`backend=sqlite-fts5`，无头 Chrome 真实打开会话验证「Anic Wiki/知识库」页签（entry inject hooks 生效）、四视图与真实只读 API 200、0 console error（S5-9 通过，详见 `docs/05-测试/宿主冒烟记录.md`）。
- 配置模型规范化：`ui.refreshIntervalMs` 夹取 500–60000（不再允许 0）、`ui.maxSearchResults` 1–10、`recall.route` 与 `compilation.autoCapture.mode` 为 volatile；`audit.sessionRecords` 兼容读取旧别名 `observability.sessionRecords`，移除 `audit.enabled`；非法配置项按 `config:<dotted.key>` 去重写入 `degraded`；`governance.approvalRequired=false` 强制 true 并降级。
- 证据混合检索拆分至 `evidence-search.ts`：`mode=lexical` 不请求向量 lane；`mode=hybrid` 或 `auto ∧ evidence.vector.enabled` 且 lane 可用时以权重 `(1.0, 0.8)`、k=60 的 RRF 融合，向量独有命中经 `index.getChunk` 补全 snippet/headingPath；lane 缺失/`none`/抛错回退词法并标 `degradedReasons:["vector"]`。
- 捕获截断改为码点上限 + UTF-8 字节权重预算（小侧 ≤16 B 完整保留，其余按比例至少 16 B，单侧 `truncateBytesHeadTail` 按完整码点保头尾插入 `…`，总字节严格 ≤4096）。
- 只读 Web 路由安全：`isCrossSite` 对 `Origin: null`、缺失 `Host`、非法 URL、主机不匹配、`Sec-Fetch-Site: cross-site` 一律 403 `forbidden_origin`；同源与无 Origin 允许。

### Fixed

- 2026-12-19 GitHub 直装 `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`：根因是 pnpm 11 `packageShouldBeBuilt()` 在 `package.json#main`（`dist/host.js`）缺失时对 `prepack` 判定必须执行构建脚本，而此前 `dist/` 被 `.gitignore` 排除。现将可复现的 `dist/host.js`/`dist/host.d.ts`/`dist/client.js` 纳入 Git（保留 `prepack` 仅用于 npm/pnpm pack 重建与校验），`dsh plugin add github:xuanyuanchumo/dsh-anic-wiki` 在无 `allowBuilds` 的 profile 下直接安装；`scripts.prepare` 由 `check-install` 强制保持未设置；新增 `scripts/check-dist-sync.mjs`（并入 `verify` 的 `build` 门禁，校验 `dist/` 已跟踪且与构建结果一致）、`scripts/smoke-git-install.mjs`（`smoke:git-install`，临时消费者 `pnpm add git+file://<repo>#HEAD` 回归）与 CI 对应步骤；文档、发布清单与宿主冒烟记录同步。
- 2026-12-19 审计发现并修复：① `MemoryLexicalIndex` TopK 容量判断在未满额时仍比较最差项，导致同分且后续 ordinal 候选被误丢（修复为 `top.length < topK` 直接接纳）；② `VaultFsStore` 将 `CHRONICLE_DIR="chronicle/daily"` 再拼 `"daily"` 形成 `chronicle/daily/daily`，导致四层目录与旧 `chronicle/<date>.md` 无法读取（新增 `CHRONICLE_ROOT_DIR` 并纳入列目录/读取候选）；③ 观测关闭清理期间重新启用丢事件（清理期最多排队 256 条并在完成后回放，`dispose` 后不再激活/写入）；④ 队列终态无限增长与活跃项无上限（活跃 ≤100 满则 `queue_full`，终态各保留 50）；⑤ 提案过期 pending 未标记与配额淘汰顺序问题（`maintenance` 统计 `{expired, removed}`，满配额先维护再 `AW_QUOTA_EXCEEDED`）；⑥ Vault `index.md` 写入覆盖自定义内容（改为受管标记区块 `<!-- anic-wiki:index:start/end -->` 且保留自定义内容、未知 frontmatter 字段与自定义 index）；⑦ `recall.route` 强制路由时未过滤另一平面候选（预算裁决前按路由过滤平面）；⑧ 编译校验 `P4` 在 `index.md` 缺失时漏报（补 `index_inconsistent`）并支持 `@hash16` stale 校验。
- `compiler.ts` 将 `slugTitle`、LLM 增强/审稿编排迁至 `compiler-llm.ts`（`compiler.ts` 保持 ≤400 行）；`CompileInput` 增加 `useLlm?`，`CompileResult` 增加 `degraded?`/`llmReason?`/`llmSuggestions?`；`awiki_compile` 透传 `useLlm` 并对齐信封 `degraded` 与 `data.llmReason`/`data.llmSuggestions`。
- 默认测试基线更新为 27 个测试文件 127 项通过 + 基准 1 项跳过（共 28 文件/128 项）；All files 覆盖 95.75/84.68/98.90/97.76；DSH 自带 Node `v24.22.3` 下 `pnpm run build`、`check-build` 与 17 道门禁全绿；真实隔离 `sb-web` 复验 `caps=11/12`、`tools=10/0`、`host.degraded=[]`、`degraded=[]`、`backend=sqlite-fts5`；无头 Chrome 真实打开会话验证「Anic Wiki/知识库」页签、四视图与真实只读 API 200、0 console error（S5-9 通过）。
- 只读 Web 路由搜索参数收紧：`q` 空/超 500 字符返回 400 `missing_q`/`q_too_long`，不再静默截断；`ui.maxSearchResults` 上限从 50 统一为 10；`StatusDto/ProposalDto/SearchResultDto/RecallTraceItem` DTO guards 严格校验；CSS 作用域插件 `scopeCss` 改为字符解析器（逗号逐选择器、递归穿透 `@media/@supports/@container/@layer/@document`、原样保留 `@keyframes` 等）。
- `session/event` 移除了 `processing` 丢事件标志，改为串行 enqueue 链；补充 jobs 适配器与 worker 的单元/集成测试。

## [0.1.0] - 2026-12-17

### Added

- 首个可运行实现（0.1.0 线）：证据平面（SQLite FTS5 + LIKE/内存词法回退、导入幂等、精确引用读取）、编译平面（Wiki 存储、自动捕获队列、确定性编译与 Lint、提案审批提交）、共享召回层（意图路由、RRF/预算裁决、pre-step 注入、systemPrompt 慢快照）、可观测双通道（JSONL 事件 + 日统计，可关闭零持久化）、只读 React 19 工作台与 `/api/anic-wiki/*` 只读 API，以及 10 个 `awiki_*` 工具和 `/awiki-*` 命令。
- 工程与发布基线：TypeScript 7 + Vite+ 1.11（Vite 8 / Vitest 5 / Oxlint / Oxfmt / tsdown）、Vite React 客户端 loader、`dsh-plugin.json`、单层 `cordis.patch.yml`、`skills/anic-wiki.md`、零依赖门禁脚本与 CI/发布工作流。

### 升级注意

- Host 运行时要求 Node >= 24.22.3（`engines.node`）；本地 Node 22 可用于开发与门禁脚本，`node:sqlite` 不可用时自动回退内存词法索引并标记 `degraded:sqlite`。
- Host 运行时零依赖；`dependencies` 为空。`@deepseek-ai/schemastery`、`react`、`react-dom` 为 optional peer，由宿主提供。
- 写入 Vault 始终需要宿主审批；审批能力缺失时提案保持 `pending` 并返回 `NOT_APPROVED`，磁盘零变化。
