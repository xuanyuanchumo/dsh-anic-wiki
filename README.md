---
title: dsh-anic-wiki 研究卷
doc_id: root-readme
status: current
version: 0.2.0
updated: 2026-12-20
owner: research
source_of_truth:
  - docs/doc-manifest.json
derived_from: []
---

# dsh-anic-wiki · 双平面知识底座插件研究与开发文档集

`dsh-anic-wiki` 是目标插件名（可改）。目标：整合 **`dsh-llmwiki`（`chancelu/dsh-llmwiki`、`detpecca/LLM-Wiki` + `@detpecca/dsh-llm-wiki`）** 与 **`dsh-knowledge-base`（`htcqp802/dsh-knowledge-base`）** 的优点，再用 DSH 原生 API 与会话能力重接线（四份上游均为 MIT）。插件把两类知识能力合入同一个 DSH 插件：

- **证据平面（Evidence Plane）**：来源驱动的文档切块、词法检索与可选向量检索，回答“原文怎么说”。
- **编译平面（Compilation Plane）**：会话驱动的 Wiki 编译、自动捕获与 RRF 召回，回答“关于这个主题积累了什么”。
- **多知识库分型（FR-29/FR-30，[ADR-007](docs/07-决策/ADR-007-多知识库分型与无表情现代前端.md)）**：内置冻结 `general`（通用知识库）/`experience`（经验知识库）/`project`（项目知识库），配置 `knowledgeBases.{defaultWrite,recallScope,custom[]}`（volatile）支持最多 16 个 kebab-case 自定义库（`captureMode ∈ off|proposal`）；归属贯穿 Vault frontmatter `kb`、SQLite `documents.kb_id`（`EVIDENCE_SCHEMA_VERSION=2` 幂等 `ALTER TABLE` + `user_version=2`）、内存索引、raw 指针、提案、导入（同 sha 改库重索引）、编译、召回范围（证据含向量候选/Wiki/trace）、五个工具 `kb` 参数、只读 `/search?kb=`（未知 400 `unknown_kb`）与 `StatusDto.knowledgeBases`；会话自动捕获每次 `turn/end` 按 live `defaultWrite` 解析目标库与 `captureMode`（目标库 `off` → `skipped:kb_capture_off`），队列/提案/页面贯穿 `kbId`；旧页面/旧库/旧 Host 全部 fail-soft。入口能力差异（`conversation.view`/`main`/`sidebar.panellist`）见 [06 号研究文档](docs/01-研究/06-多知识库分型与宿主入口能力差异.md)。

- **共享会话集成层与治理层**：统一意图路由、Token 预算裁决、写入审批、降级可见性、可观测双通道与解释面。
- **现代化无表情工作台（四入口，Client 视图层）**：按 DSH Cordis 客户端契约（`apply/inject=["slots"]` + `ctx.slots.inject` 声明感知 + `ctx.effect` 清理绑定）提供会话页签「Anic Wiki/知识库」（`conversation.view`）、左侧栏入口「Anic Wiki 知识库」+ 全局面板（`sidebar.panellist` + `main` keyed slot，id/key 同为 `dsh-anic-wiki`、`scope: root`；主面板无 composer 预留、最大宽度 1120px 居中、`<h1>` 标题并显示「全局面板」徽标，在 `layout` 服务存在时提供「返回会话」）、宿主原生设置分区「Anic Wiki 知识库设置」（`settings.section`/`settings.section.icon`，`id="anic-wiki"`、`order=80`，`surface="settings"` 初始「设置」页，旧宿主缺槽位时跳过）；仅 `main` 成功才挂侧栏行。工作台共 **6 页签**：状态/知识库/检索/召回/提案/设置——状态页展示「知识库分型」卡片与「默认写入/逐轮召回」配置摘要；**知识库详情页**顶部 hero 卡片展示 GitHub 仓库（`https://github.com/xuanyuanchumo/dsh-anic-wiki`）与问题反馈外链、版本 chip、知识库/文档/页面统计与每类显示条数选择，下方支持切库、默认写入/召回范围徽标、页面/文档清单与截断提示、空态/失败重试、直达检索与跳转设置（不泄露服务端路径）；**设置页**提供配置表单（本地校验先于请求、最小 diff 保存、revision 409 冲突刷新；「知识库路由与扩展」支持默认写入、逐轮召回范围与自定义知识库列表的名称/说明/捕获模式编辑、新增与移除，移除被引用库自动回退 `general`）、模型切换（宿主模型目录为空时诚实降级提示，支持「刷新模型目录」与选中模型说明）与治理反馈入口（仅显示 16 位 `noteHash` 不回显原文、显示进程内「反馈记录」历史且可刷新、附 GitHub Issues 外链）；受控写仅限 `POST /config`（含 `knowledgeBases.custom` 整表严格校验与 `kb_in_use` 引用保护）、`POST /model`、`POST /feedback`，只读 `GET /feedback?limit=` 仅返回脱敏历史（同源 + `x-anic-wiki-request: 1` + `application/json` + 16 KiB + 字段白名单 + 乐观锁），页面/文档/提案等知识内容保持严格只读，无审批/删除按钮；全部图标使用 `Icon.tsx` 内联 SVG，不使用 emoji 或符号字体；`client-css` 扫描禁止 emoji/符号码段并断言拆分的 `chrome/status-panel/kb-panel/console-panel/settings-panel/workbench` 六个 CSS 模块（均使用 DSH 官方主题令牌、0.5px 边框、hover/reduced-motion 媒体约束、单文件 ≤400 行）；旧 Host 缺字段/缺槽位全部 fail-soft。

本仓库当前处于**实现落地与文档集 0.2.0 / 包版本 0.2.0 对齐**阶段（含 Issue #12 多知识库分型、Issue #18 状态闭环、Issue #22 知识库/设置页与宿主设置分区与 Issue #24 自定义知识库编辑、知识库顶部 GitHub 卡片和反馈历史迭代）：研究卷（6 篇）+ 8 篇 ADR + 文档集（需求 2 + 总体设计 2 + 详细设计 3 + 开发 1 + 测试 3 + 发布 1 + 文档中心 1 + 决策 8，manifest 共 28 份）齐备（`docVersion: 0.2.0`）；Host（`dist/host.js` 334,692 B，零运行时依赖）、现代化无表情 React 19 工作台（6 页签；`dist/client.js` 142,656 B）、10 个 `awiki_*` 工具、3 个 `/awiki-*` 命令、只读 UI API + 三类受控写 + `GET /feedback` 历史、可观测双通道与 17 道门禁（DSH 自带 Node 24.22.3 下全绿；`vp check` 207 文件 0 告警；默认测试 44 个文件 237 项通过 + 基准 1 项跳过，共 45 文件 / 238 项；覆盖率 94.38/85.63/97.57/96.55）均已落地；模型复用宿主能力（`ctx.llm` + `agentDefaultModel`），可选适配器经 `ctx.subprocess` 支持 docx/pdf 提取并提供 none/embedding 向量 lane 与纯 Node DOCX 内置回退。2026-12-20 知识库顶部卡片、自定义知识库受控写前端、反馈历史与模型目录刷新（Issue #24，分支 `feature/ANIC-24-kb-settings-feedback-completion`）：`src/shared/project-info.ts` 集中 `PROJECT_NAME`/`PROJECT_REPO_SLUG`/`PROJECT_LINKS`；`KnowledgeBasePanel.tsx` 顶部改为 `aria-label="知识库顶部卡片"` 的 hero 卡片（GitHub 仓库/问题反馈外链、版本 chip、知识库/文档/页面统计、每类显示条数选择，均在 `kb-panel.module.css`）；新增 `src/shared/kb-validation.ts` 严格校验自定义知识库元素（未知键/大写/内置/重复 ID/超 16/超长/控制字符/非法捕获模式直接拒绝不截断）与 `src/shared/settings-kb-patch.ts`（同 patch 重建注册表校验 `defaultWrite`/`recallScope`，移除仍被引用库返回 `kb_in_use`→400）；`SettingsConfigDto.knowledgeBases.items[]` 新增可选 `description`（旧 Host 兼容）；新增 `KnowledgeBaseConfigGroup.tsx` 实现自定义库增删改编辑器与移除回退；新增 `FeedbackRecordDto`/`FeedbackListDto`、`ConsoleService.listFeedback(limit)`（倒序、clamp 1..50 默认 20、只返回 `kind/targetId/noteHash/createdAt`、不返回原文）与只读 `GET /feedback?limit=`（缺失服务 503 `feedback_unavailable`，`/feedback` 非 POST 405 `Allow: GET, HEAD, POST`），`FeedbackCard.tsx` 展示「反馈记录」列表（本次提交标记、与服务端历史去重最多 10 条、刷新按钮与内联错误）；`ModelSwitchCard.tsx` 增加「刷新模型目录」与模型说明；版本提升至 `0.2.0` 且 `scripts/smoke.mjs` 从 `package.json` 读取版本；`vp check` 207 文件 0 错误 0 告警，测试 44 文件 237 项通过 + 基准 1 项跳过（共 45 文件 / 238 项；覆盖率 94.38/85.63/97.57/96.55），`dist/host.js` 334,692 B、`dist/host.d.ts` 32,335 B、`dist/client.js` 142,656 B，隔离真实 DSH `0.3.0-rc.4` 双探针通过（既有综合探针无回归 + Issue #24 功能探针：顶部卡片外链、自定义库 API/UI 增改移除回退、`kb_in_use`/`invalid_patch`/`unknown_kb`、反馈历史脱敏与 `GET /feedback`、模型目录刷新、宿主设置分区，`ERRORS` 仅预期负向资源日志、stderr 空，见 [宿主冒烟记录](docs/05-测试/宿主冒烟记录.md) §2.15）。此前的 Issue #22 已完成并随 `v0.1.0` 发布；本轮 `v0.2.0` 发布流程（PR、tag、Release、全新隔离 profile GitHub 直装复验）见 CHANGELOG 与宿主冒烟记录 §2.15。2026-12-20 知识库详情页、设置页、受控写与宿主设置分区（Issue #22，分支 `feature/ANIC-22-kb-settings-console`）：新增 `src/shared/settings.ts`（配置投影/白名单 patch/最小 diff/反馈与模型校验）与 `src/host/console-service.ts`；新增只读 `GET /kb?kb=&limit=`（不泄露 `sourcePath`，未知/全量 kb 400 `unknown_kb`）、`GET /settings`（宿主能力缺失时诚实降级 `editable=false`）与受控写 `POST /config`、`POST /model`、`POST /feedback`（同源 + `x-anic-wiki-request: 1` + `application/json` + 16 KiB + 字段白名单；乐观锁 `expectedRevision` 冲突 409 `settings_conflict`；模型空目录 503 `model_unavailable`、未知 400 `model_unknown`、读回失败 503 `model_switch_unavailable`；反馈仅保存说明 SHA-256 前 16 位 `noteHash` 不落原文）；工作台扩为 6 页签（状态/知识库/检索/召回/提案/设置），新增知识库详情页与设置页（配置本地校验 0 请求、保存/还原、冲突刷新、模型切换降级提示、治理反馈与 GitHub Issues 外链），并新增宿主原生设置分区 `settings.section`/`settings.section.icon`（`Anic Wiki 知识库设置`，`surface="settings"` 初始设置页，可关闭，旧宿主缺槽位跳过）；知识内容保持严格只读；新增 [ADR-008](docs/07-决策/ADR-008-受控设置与宿主设置分区.md)、FR-31、UC-16 与 4 个专项测试文件，同步 docs 全量文档；`dist/host.js` 334,692 B、`dist/host.d.ts` 32,335 B、`dist/client.js` 142,656 B，17 道门禁全绿（44 文件 237 项通过 + 基准 1 项跳过，共 45 文件 / 238 项；覆盖 94.38/85.63/97.57/96.55），隔离真实 DSH `0.3.0-rc.4` 单探针通过（`main` 6 页签/18 SVG/无 emoji/`maxWidth=1120px`、`/kb`/`/settings` 200、写路由安全矩阵 403/415/400/405/413/503、配置 revision 0→2→4 与 409 冲突、本地非法值 0 请求、模型空目录降级提示、反馈哈希不回显且清空、宿主设置分区打开/关闭，`ERRORS` 仅预期负向资源日志、stderr 空，见 [宿主冒烟记录](docs/05-测试/宿主冒烟记录.md) §2.14）；分支提交 `2f22692` 经 PR #23（`Closes #22`）以 rebase 合并为 main 提交 `bf44aac`，合并后 `main` 上 `pnpm run verify` 17 道门禁全绿且 `pnpm run smoke:git-install` 通过（`ok git-hosted install @bf44aac skipped build scripts and shipped prebuilt dist`）。2026-12-20 多知识库隔离、编译加固与前端状态闭环（Issue #18，分支 `feature/ANIC-18-kb-isolation-hardening`，PR #19 合并 `0630972`）：新增编年史 `dailyPageIdFor`/`resolveDailyPageTarget`/`dailyFileStem` 隔离多库同日页面（`general` 与同库旧页兼容 `daily-YYYY-MM-DD`，自定义库为 `daily-<kbId>-YYYY-MM-DD` 且文件落 `chronicle/daily/<kbId>-<date>.md`，`memory_save` 缺省按 live `defaultWrite` 解析）；`resolveAutoCompilePageId` 自动编译跨库同名冲突改用 `-<kbId>`/确定性哈希后缀（显式 `targetPageId` 保留迁移）；编译与存储统一单行净化标题、20 项 ×80 字符清洗 aliases/tags，校验器拒绝非法 `kbId` 与控制字符；`MemoryLexicalIndex` 词频 6 位字段按 63 截断修复 64 次进位污染；`ImportService.importDocument` 补 `kbId?`；`searchEvidenceHybrid` 将 `kbIds=[]` 归一为全部（低层索引 `[]` 仍空）；`StatusDto` 增加可选 `knowledgeBaseConfig`，状态页新增「默认写入/逐轮召回」配置条与卡片徽标、召回/提案面板知识库筛选下拉，检索范围切换失败时清旧结果；`dist/host.js` 294,004 B、`dist/host.d.ts` 32,170 B、`dist/client.js` 64,367 B，17 道门禁全绿（202 项通过 + 基准 1 项跳过，共 41 文件 / 203 项；覆盖 94.38/85.49/97.57/96.54）与隔离真实 DSH 侧栏探针复跑通过（配置条/徽标、KB 筛选与 `/status` 摘要，`ERRORS=[]`、stderr 空，见 [宿主冒烟记录](docs/05-测试/宿主冒烟记录.md) §2.13）；PR #19（`Closes #18`）以 rebase 合并为 main 提交 `0630972`，合并后 `main` 上 `pnpm run verify` 17 道门禁全绿且 `pnpm run smoke:git-install` 通过（`ok git-hosted install @0630972 skipped build scripts and shipped prebuilt dist`）。2026-12-20 多知识库分型与无表情现代化前端迭代（Issue #12，分支 `feat/ANIC-12-kb-scopes-modern-ui`）：新增 L0 `src/shared/knowledge-bases.ts`（三类冻结内置库 + `knowledgeBases.custom[]` ≤16 自定义库）与 `src/tools/kb.ts`，配置 `knowledgeBases.{defaultWrite,recallScope,custom}` volatile 热生效并逐字段降级；SQLite schema v2 幂等补 `documents.kb_id` 与 `PRAGMA user_version=2`，`indexHash`/FTS/LIKE/内存索引按 `kbIds` 过滤；Vault frontmatter `kb`、旧页归属推断与显式迁移、raw/提案 `kbId`、导入同 sha 改库重索引、`RecallEngine` 显式 `kbIds`/live `recallScope` 过滤（含向量候选与 trace `kbScope`）；五个 `awiki_*` 工具新增可选 `kb` 参数并拒绝未知库；`StatusDto.knowledgeBases` 与只读 `/api/anic-wiki/search?kb=`（未知 400 `unknown_kb`）；前端新增内联 SVG `Icon.tsx`、拆分三个 CSS 模块、知识库分型卡片（含旧 Host 回退）、检索范围下拉联动、召回 `kbScope` 与提案 `kbId` 徽标、主面板最大宽度 1120px 与「返回会话」文案；新增研究 06、ADR-007、FR-29/30、UC-14/15 与 4 个专项测试文件；真实 DSH `0.3.0-rc.4` 隔离双探针验证三卡片、无 emoji（10 个 SVG 图标）、`/search?kb=experience`、未知 kb 400、返回会话关闭与会话页签渲染，均 `ERRORS=[]`、stderr 空（见 [宿主冒烟记录](docs/05-测试/宿主冒烟记录.md) §2.9）。2026-12-20 复制反馈竞态修复（Issue #14，分支 `bugfix/ANIC-14-copy-feedback-race`）：`SearchPanel` 不再用 `useEffect` 重置复制状态，改为按当前 `result` 引用与 `explainQuery` 派生展示，消除结果到达后的被动 effect 清空「已复制」的竞态，并保证旧复制迟到解决不污染新结果；新增 `workbench-a11y` 回归用例，重建 `dist/client.js`（59,688 B），17 道门禁与隔离真实 DSH 侧栏探针复跑通过（见 [宿主冒烟记录](docs/05-测试/宿主冒烟记录.md) §2.10）。2026-12-20 自动捕获知识库路由与卡片检索联动（Issue #16，分支 `feature/ANIC-16-capture-kb-routing`）：新增 `resolveCaptureTarget(descriptors, live defaultWrite)`，会话 `turn/end` 按目标库捕获模式执行（`off` → `skipped:kb_capture_off`），`QueueItem.kbId` 持久化并由 `buildDailyProposal` 写入提案根 `kbId` 与 `patch.kbId`，审批提交后页面归属一致；状态页知识库卡片新增「在检索中筛选」按钮直达检索范围，`SearchPanel` 空结果也展示当前知识库范围；新增/扩展单测、端到端与组件测试，`dist/host.js` 287,196 B、`dist/host.d.ts` 31,886 B、`dist/client.js` 60,821 B，17 道门禁全绿（194 项通过 + 基准 1 项跳过，共 41 文件 / 195 项；覆盖 94.44/85.18/97.5/96.58）与隔离真实 DSH 侧栏探针复跑通过（`CARD_ACTION` 经验库选中/空结果范围提示，`ERRORS=[]`、stderr 空，见 [宿主冒烟记录](docs/05-测试/宿主冒烟记录.md) §2.11）；分支提交 `af29d3b` 经 PR #17（`Closes #16`）以 rebase 合并为 main 提交 `8895e8a`，合并后 `main` 上 `pnpm run verify` 17 道门禁全绿且 `pnpm run smoke:git-install` 通过（`ok git-hosted install @8895e8a skipped build scripts and shipped prebuilt dist`）。2026-12-19 双入口与审计迭代（Issue #5，分支 `feature/ANIC-5-sidebar-main-panel-ui`，已通过 PR #6 以 rebase 合入 `main` @ `9c2b819`）：新增左侧栏 `sidebar.panellist` 入口与 `main` 全局面板（与页签同 id `dsh-anic-wiki`；仅 main 注册成功才挂侧栏行，无 main 不挂侧栏行；无 `layout` 不显示返回按钮；侧栏图标内联 SVG；`dsh.client.inject` 增加 `@deepseek-ai/dsh-client-ui-layout`），并修复 `ui.refreshIntervalMs` 允许 `0` 禁用轮询、`routePrefix:"//"` 归一化漏洞、客户端/服务端校验同语义与冻结快照、Unicode 码点长度校验、`parseIntParam` 单一实现、空/超长查询提交中止在途搜索、不可用后端健康告警与 `WorkbenchChrome↔workbench` 类型循环；真实隔离沙箱已完成侧栏入口/全局面板/返回会话专项探针（`ERRORS=[]`、服务端 stderr 空），记录见 [宿主冒烟记录](docs/05-测试/宿主冒烟记录.md) §2.4/§2.6；实现状态与已知差异见 [开发指南 §1](docs/04-开发/01-开发指南.md)。2026-12-19 客户端加固迭代（Issue #8，分支 `bugfix/ANIC-8-client-workbench-hardening`）：修复 `[data-anic-wiki]` 作用域选择器与根 `<section>` 失配（改用 `display:contents` 外层作用域节点，真实宿主计算样式确认 `display:flex/flexDirection:column/maxWidth:1180px/overflowY:auto/padding` 生效）；`normalizeRoutePrefix` 收敛单前导斜杠段路径并拒绝 `//evil`/点段；两端统一整数校验（非整数 `refreshIntervalMs`/`maxSearchResults` 判非法）；`Workbench` 直接 props 刷新间隔兜底、`refreshIntervalMs=0` 禁用可见性自动刷新、`maxSearchResults` 收缩同步上限并重跑已有检索、超长检索词清空 `lastQuery` 防旧查询重试；`apply` 经 `ctx.effect` 绑定清理、`layout` 延迟到 `entry.inject` 解析；`createUiApi`/`buildUiUrl` 处理直接传入前缀并透传响应体读取阶段 AbortError；新增 `tests/client/workbench-hardening.test.tsx`（4 项）与侧栏/契约回归用例。2026-12-20 客户端主题/并发/可访问性加固（Issue #10，分支 `bugfix/ANIC-10-client-theme-polling-a11y-hardening`）：按 DSH 官方主题令牌重写 `workbench.module.css`（真实 `warn/error/success/business-tertiary`、`0.5px` `border-l2`、focus ring、`--dsh-frame-top-clearance`/`--dsh-composer-height`、hover/reduced-motion 媒体查询、根节点自有 CSS `display:contents` 规则且移除内联样式）；抽取 `use-workbench.ts`，后台状态刷新在途合并、手动刷新替换后台请求、拆分定时器/可见性 effect、在途检索随 `limit`/`maxSearchResults` 变化重跑、卸载 abort 并忽略迟到响应；`useId` 实例前缀消除双入口 DOM id 冲突，搜索移除 `maxLength` 并完全按码点计数校验、复制播报 `aria-live`；`isCrossSite` 拒绝 `same-site`/未知 `Sec-Fetch-Site`、异常 `Origin`/`Host` 并大小写与默认端口归一；`options.ts` 以 `Object.hasOwn` 探测引用字段并补齐嵌套 `ui` 引用订阅；`dsh-client-loader` 样式节点复用更新；新增 5 个测试文件（`workbench-concurrency` 5 项、`workbench-a11y` 3 项、`client-loader` 1 项、`view-options-sync` 2 项、`client-css` 4 项）并增补已有回归；隔离真实 DSH `0.3.0-rc.4` 双探针（含无内联样式 `STYLE_STATE`、`HARDENING_STATE`、真实 token 解析与四视图）均 `ERRORS=[]`、stderr 空。

## 安装

**从 GitHub 安装（无需 `allowBuilds`）**：仓库已提交可复现的预构建 `dist/`（`host.js` / `host.d.ts` / `client.js`）。pnpm 11 仅在 git 包缺少 `package.json#main` 指向的入口时需要执行 `prepack`/`prepublish` 构建；入口随仓库提供后直接跳过构建授权，且本包不设置 `scripts.prepare`。

```powershell
# 从 GitHub 安装（建议锁定发布 tag 或 commit）
dsh plugin --profile <profile> add github:xuanyuanchumo/dsh-anic-wiki#v0.2.0
# 或安装默认分支最新提交
dsh plugin --profile <profile> add github:xuanyuanchumo/dsh-anic-wiki
```

- **首次发布 `v0.1.0`**：GitHub Release [v0.1.0](https://github.com/xuanyuanchumo/dsh-anic-wiki/releases/tag/v0.1.0) 附带 `dsh-anic-wiki-0.1.0.tgz`（SHA-256 `4b8d5848…`）与 `SHA256SUMS`；已在全新隔离 `sb-verify` profile 验证 `github:xuanyuanchumo/dsh-anic-wiki#v0.1.0` 直装成功。
- **版本 `v0.2.0`**：包含 Issue #24 自定义知识库编辑、知识库顶部 GitHub/问题反馈卡片、反馈历史与模型目录刷新；随 annotated tag `v0.2.0` 与 GitHub Release 发布 tarball 与 `SHA256SUMS`（具体大小/哈希见 Release 资产与 `CHANGELOG.md`）。npm registry 暂未发布（仓库未配置 `NPM_PUBLISH_ENABLED`/Trusted Publishing）。

- 若使用早期提交（`e057604` 及更早，不含 `dist/`），会触发 `ERR_PNPM_GIT_DEP_PREPARE_NOT_ALLOWED`；更新到包含本修复的提交即可，不需要给 profile 的 `pnpm-workspace.yaml` 添加 `allowBuilds`。`pnpm` 自动写入的 `set this to true or false` 占位行可删除（不影响安装）。
- **本地开发**：`pnpm run build` 后执行 `dsh plugin --profile <profile> add link:<仓库路径>`（`link:` 读取工作区 `dist/`，源码改动后需重新构建并重启）。
- **离线 tarball**：`pnpm pack` 生成 `dsh-anic-wiki-0.2.0.tgz`，再执行 `dsh plugin --profile <profile> add file:<tgz 路径>`。
- **维护门禁**：`pnpm run verify` 的 `build` 门禁追加 `check-dist-sync`（校验 `dist/` 已跟踪且与构建结果一致）；`pnpm run smoke:git-install` 在临时消费者中以 `git+file://<repo>#HEAD` 无 `allowBuilds` 回归安装路径。

## 结论摘要

1. **附件方案方向成立，但有五个宿主假设需要校正。** `systemPrompt.context` 是“注册动态上下文快照”，不是“每轮召回注入”；逐轮召回应由 `agent/pre-step` 的唯一裁决器完成。`session/event` 是提交后 fire-and-forget 事件，捕获必须走异步持久队列并做幂等。`appendPluginRecord()` 是唯一合法的插件记录 API，禁止裸 `session.append(customType, ...)`；但真实 DSH 0.3 将其标注为实验包接缝，外部插件不应调用（本项目仅在宿主显式暴露写入方法时使用，主观测走双通道 JSONL）。v4 会话的 `source` 采用生产者自有 `kind`（如 `plugin:anic-wiki/recall`），旧的 `{ kind: 'plugin', plugin }` 包装已被替换。插件激活还必须遵守三条红线：不导出 `export default`、可选服务只经 `ctx.get()`、工具 JSON Schema 的 `type` 只写单类型字符串。
2. **可观测性不是“多打日志”，而是四条可回答的问题链。** 每条链路都要能回答：召回有没有跑、注入了什么、砍掉了什么、为什么没写库。实现上采用双通道：本地运维遥测（JSONL 日志 + 统计，默认脱敏留存，关闭即零持久化）与会话内治理记录（`plugin:anic-wiki/*`，`ignorable: true`，只记 ID/哈希/计数）。
3. **质量属性裁决顺序固定为：正确性与健壮性 > 隐私与安全 > 可维护与可读 > 可观测 > 预算与性能 > 扩展性。** 功能丰富度向延迟让步，日志详略向隐私让步，抽象层数向可读性让步。
4. **扩展性靠 9 个端口（Port）与“至少两种实现才抽象”的纪律，不靠大而全的框架。** Host 核心运行时零依赖；`node:sqlite` 经探测后启用，FTS5 不可用或桌面运行时差异时自动降级为内存存储，并在状态工具中显式暴露原因；客户端只通过共享 DTO 与只读 API 读取数据。
5. **参考实现的经验可以复用，但文档目标要变成可执行门禁。** `dsh-plugin-git-dev-kb` 0.14.0 的 `ctx-get`、`host-probe`、本地可观测性、`appendPluginRecord`（后经 0.3 源码核对为实验接缝，已改为可选能力）、发布闭包与适配后的 **17 道 `pnpm run verify` 门禁**（见 03 号文档 §4）值得沿用；其文档自定的“单文件 ≤ 400 行”在实测中已被 664 行的可观测性模块突破，新项目把行数、依赖方向、Schema 预算、构建产物与文档链接都做成脚本检查。
6. **整合三源：证据取 `dsh-knowledge-base`、会话闭环与 RRF 取 `chancelu/dsh-llmwiki`、编译校验/Error Book/溯源取 `detpecca/LLM-Wiki`。** 证据库升级为 `documents/chunks/chunks_fts` + chunk 级引用/偏移/哈希 + 启动降级；编译平面用 TypeScript 重写算法 1 骨架并统一走两阶段审批；所有上游的内部接缝与静默写入被替换为 `agent/pre-step`、持久队列、可选会话记录接缝与双通道观测（05 号文档）。
7. **技术栈由 ADR-005 锁定：全仓 TypeScript strict，单一 `vite.config.ts` 统一 pack（Host → `dist/host.js`+`d.ts`）/ build（Client → `dist/client.js`，`__ModuleLoader__` 工厂，React 19 宿主共享 external）/ test（Vitest 4 via `vite-plus/test`）/ check（类型+Oxlint+Oxfmt）；数学模型与算法规格独立成篇，给出公式、不变量与复杂度。**
8. **开发与发布按 10 个阶段（S0–S9）闭环。** 研究决策 → 脚手架与工具链 → 纯核心与数学规格 → 宿主装配 → 离线冒烟 → 隔离沙箱真机验证（含工作台 S5-9）→ 文档与追溯 → 发布闭包 → 标签驱动 CI 发布 → 市场收录与发布后验证。每个阶段都有退出条件与可复现命令。

## 文档地图

### 开发文档集（实现依据）

| 文档 | 内容 | 先读谁 |
| ---- | ---- | ---- |
| [01 · 需求规格说明](docs/01-需求/01-需求规格说明.md) | 产品目标、范围、FR-01..FR-31（含多知识库 FR-29、无表情现代前端与入口差异 FR-30、受控设置与宿主设置分区 FR-31）、NFR 映射、优先级、去糟粕清单 | 产品/开发/测试 |
| [02 · 验收用例与场景](docs/01-需求/02-验收用例与场景.md) | UC-01..UC-16 端到端场景（含 UC-14 多知识库、UC-15 入口差异、UC-16 受控配置/模型/反馈）、金标 fixture、验收证据 | 测试/评审 |
| [总体架构设计](docs/02-总体设计/01-总体架构设计.md) | 系统上下文（含 Client 与构建流水线）、L0–L5 分层、组件、数据流、9 端口、配置总览（含 `ui`）、生命周期 | 架构/开发 |
| [数据与存储设计](docs/02-总体设计/02-数据与存储设计.md) | 类型化数据结构（Document/Chunk/Page/Proposal/Queue/Trace/DTO）、证据库 DDL、Vault 规范、提案、队列、Error Book、观测存储、迁移 | 开发 |
| [宿主集成与契约设计](docs/03-详细设计/01-宿主集成与契约设计.md) | `dist/host.js` 入口导出、激活序列与清理、host-probe、pre-step、context 快照、session/event、审批、工具 schema、错误码、客户端稳定组件与 entry inject hooks、只读 API 与受控写（`/kb` `/settings` `/config` `/model` `/feedback`）契约 | 开发 |
| [核心算法与工具设计](docs/03-详细设计/02-核心算法与工具设计.md) | 切块、检索、页面权重与 RRF、意图路由、预算裁决、捕获、编译校验、脱敏、工具行为（与数学模型一致） | 开发 |
| [数学模型与算法规格](docs/03-详细设计/03-数学模型与算法规格.md) | 记号、TS 核心数据结构与不变量、切块/预算/检索/RRF/意图路由公式、状态机、定理与复杂度、数值编码边界 | 算法/开发/评审 |
| [开发指南](docs/04-开发/01-开发指南.md) | 仓库结构（TS/Vite+）、工程约定、`vite.config.ts` 示意、WP-01..WP-10、**17 道门禁**、S5 沙箱命令、执行版红线 | 开发 |
| [测试计划与用例矩阵](docs/05-测试/01-测试计划与用例矩阵.md) | Vitest 分层（含 jsdom 客户端）、数学不变量/客户端构建/UI API/受控写安全矩阵、45+10 验收 ID 与 UC-14/15/16、FR-29/30/31 映射、S5-9、进入退出标准 | 测试 |
| [发布流程与检查清单](docs/06-发布/01-发布流程与检查清单.md) | 双轨版本策略、`package.json`/`dist/` 发布物清单、`dsh.client` 声明、CI/发布工作流（pnpm）、检查清单、回退、NOTICE/PROVENANCE 模板 | 发布 |

### 研究卷与决策（设计依据）

| 文档 | 内容 | 先读谁 |
| ---- | ---- | ---- |
| [docs/README.md](docs/README.md) | 文档中心、阅读顺序、治理规则 | 第一次进入 |
| [01 · 质量属性研究](docs/01-研究/01-质量属性研究.md) | 可观测性、扩展性、可维护性、可读性、可靠性、性能预算、安全隐私、兼容性八维设计与 45 条验收指标 | 关心“怎么做得好” |
| [02 · 参考对标与宿主契约](docs/01-研究/02-参考对标与宿主契约.md) | 附件方案逐条核对、DSH 官方契约表（含客户端模块与 React 19）、参考包模式解剖与证据索引 | 关心“依据是什么” |
| [03 · 开发与发布工作流规范](docs/01-研究/03-开发与发布工作流规范.md) | S0–S9 阶段、17 道门禁矩阵、CI/CD（pnpm + Node 24）、双轨版本纪律、红线与检查清单 | 关心“怎么交付” |
| [04 · 追溯矩阵与路线图](docs/01-研究/04-追溯矩阵与路线图.md) | 质量场景/UP/FR → 机制 → 验证追溯、ADR 台账（001–008）、风险登记（R-01..R-21）、里程碑 M0–M8、开放问题 Q1–Q13 | 关心“先做什么” |
| [05 · 上游源码解剖与整合方案](docs/01-研究/05-上游源码解剖与整合方案.md) | `chancelu/dsh-llmwiki`、`detpecca` llmwiki、`htcqp802/dsh-knowledge-base` 逐仓解剖、能力矩阵、取长补短与 DSH 原生 API 重接线 | 关心“上游怎么用” |
| [06 · 多知识库分型与宿主入口能力差异](docs/01-研究/06-多知识库分型与宿主入口能力差异.md) | 通用/经验/项目/自定义扩展知识库的配置、存储、索引、导入、编译、召回、工具、UI 全链路矩阵；`conversation.view`/`main`/`sidebar.panellist`/`settings.section` 四入口能力差异与降级；受控设置安全边界；残余风险清单 | 关心“分型如何闭环” |
| [ADR-001](docs/07-决策/ADR-001-双平面分治与单裁决器.md) | 双平面分治与 `agent/pre-step` 单裁决器 | 架构决策 |
| [ADR-002](docs/07-决策/ADR-002-证据存储可插拔与降级可见.md) | 证据存储可插拔与降级可见 | 存储决策 |
| [ADR-003](docs/07-决策/ADR-003-可观测性双通道与隐私边界.md) | 可观测性双通道与隐私边界 | 观测决策 |
| [ADR-004](docs/07-决策/ADR-004-编译写入两阶段审批.md) | 编译写入两阶段审批 | 治理决策 |
| [ADR-005](docs/07-决策/ADR-005-TypeScript与React工具链.md) | TypeScript、React 与 Vite+ 统一工具链；客户端只读工作台进 v0.1；发布只含 `dist/` | 技术栈/构建决策 |
| [ADR-006](docs/07-决策/ADR-006-客户端双入口与左侧栏全局面板.md) | 客户端双入口：会话页签 + 左侧栏 `sidebar.panellist`/`main` 全局面板；稳定组件、降级矩阵、0 轮询语义与图标内联 SVG | 客户端入口决策 |
| [ADR-007](docs/07-决策/ADR-007-多知识库分型与无表情现代前端.md) | 多知识库分型（内置三类 + 配置扩展）、SQLite v2 幂等迁移与全链路归属、无表情内联 SVG 现代前端、宿主三入口能力差异 | 知识库/前端决策 |
| [ADR-008](docs/07-决策/ADR-008-受控设置与宿主设置分区.md) | 知识内容只读、设置页经 `/config` `/model` `/feedback` 受控写、字段白名单/乐观锁/自定义头/JSON/16 KiB 安全边界、宿主 `settings.section` 分区与旧宿主降级 | 设置/前端决策 |

## 基线口径（2026-12-20）

| 对象 | 基线 | 说明 |
| ---- | ---- | ---- |
| 方案输入 | 用户上传《把 dsh-knowledge-base 的“精确证据检索”和 dsh-llmwiki 的“知识编译.md》 | 设计起点，不是权威契约 |
| 上游（点名的整合对象） | `chancelu/dsh-llmwiki` v0.1.1（`9fe9479`）；`detpecca/LLM-Wiki`（`dbdb8a0`）；`@detpecca/dsh-llm-wiki` v0.3.0（`2e235e6`）；`htcqp802/dsh-knowledge-base` v0.1.5（`c084a21`）；均 MIT | 源码级取证见 05 号文档；可移植但需 `NOTICE` + `PROVENANCE.md`；UI 不照搬 |
| 工程参考 | `dsh-plugin-git-dev-kb` 0.14.0（本地源码，HEAD `4e48b04`） | 工程实践、门禁与发布流程的主要参照 |
| 官方知识参考 | `dsh-plugin-dev-kb` 1.8.7（npm 包内嵌官方文档镜像与补充文档） | 宿主 API 与官方开发/发布口径的权威依据（含 client-modules/frontend/React 19 升级文档） |
| 宿主环境 | 真实隔离沙箱验证 DSH Desktop `0.3.0-rc.4`（`engines.node >=24.22.3`；`engines.dsh` 只设下界不设上界） | 真机验证以实际安装版本为准；能力探测 fail-soft |
| 工具链 | TypeScript strict；Vite+ `1.11.x`（`vp` CLI、`vite` 8.x、`vitest` 4.x 经 `vite-plus/test`）；React 19.3（宿主共享 external）；pnpm `11.25.0`；Node ≥24.22.3 | 决策与替代方案见 ADR-005；门禁 `.mjs` 脚本零依赖保持 Node 22 可跑 |
| 本机探针 | Node `v22.23.2`；`node:sqlite` 可用；内存库 FTS5 建表/查询通过（带 ExperimentalWarning）；`vp 0.2.6` 已装 | 只证明能力存在，不替代桌面运行时探测；`vp`/Vitest/宿主 CLI 需 Node 24 |

## 当前阶段与后续

1. 代码、测试与 17 道门禁已闭环（默认 44 个测试文件 237 项通过 + 1 个基准文件跳过，共 45 文件 / 238 项；`vp check` 207 文件 0 告警；覆盖率 94.38/85.63/97.57/96.55；`dist/host.js` 334,692 B、`dist/host.d.ts` 32,335 B、`dist/client.js` 142,656 B）；Issue #24 完成知识库顶部 hero 卡片（GitHub 仓库/问题反馈外链、版本 chip、统计与条数选择）、设置页自定义知识库严格校验与受控增删改编辑（`kb_in_use` 引用保护、移除回退 `general`）、反馈历史只读接口 `GET /feedback` 与列表、模型目录刷新与说明、共享 `src/shared/project-info.ts` 链接常量，并同步 FR-28/29/30/31、UC-16、ADR-008、研究 06、宿主契约与全量 docs；隔离真实 DSH `0.3.0-rc.4` 双探针（既有综合探针 + Issue #24 功能探针）通过（见宿主冒烟记录 §2.14/§2.15）；此前 Issue #22 完成知识库详情页（`GET /kb`）、设置页、三类受控写安全矩阵与宿主原生设置分区，PR #23（`Closes #22`）合并 `bf44aac`，已发布 `v0.1.0`；本轮 `v0.2.0` 发布流程（PR、tag、Release、全新隔离 profile GitHub 直装复验）见 CHANGELOG 与宿主冒烟记录 §2.15。
2. Issues #12/#14/#16/#18 已完成多知识库分型（通用/经验/项目 + 配置扩展）、自动捕获目标库闭环、全链路归属与范围过滤、编年史/编译跨库隔离、无表情现代化前端与 DSH 入口能力差异闭环；新增知识库/配置/存储迁移/端到端/UI 专项测试，更新文档集与门禁（`check-trace` 动态发现 FR），并完成 17 道门禁、隔离真实 DSH 侧栏主面板探针（配置摘要/徽标、知识库卡片动作、三知识库卡片、`maxWidth=1120px`、无 emoji SVG 图标、`/search?kb=experience`、空结果范围提示、召回/提案 KB 筛选、未知 `kb=ghost` 400、返回会话关闭）与会话页签探针（「会话页签」徽标与三卡片）回归（`ERRORS=[]`、服务端 stderr 空；证据见宿主冒烟记录 §2.9/§2.11/§2.13 与开发指南 §1）。
3. Issue #22 真机边界如实记录：隔离默认 profile 模型目录为空，模型切换真机仅验证降级提示与 `POST /model` 503 `model_unavailable`，成功切换/读回校验与 400 `model_unknown` 由 `console-service.test.ts` 假宿主覆盖；沙箱 `/kb` 详情为空清单，非空页面/文档清单与截断由组件/单元测试覆盖；跨站 Origin 403 由 `web-console-routes.test.ts` 覆盖。
4. 上一轮 Issue #10（分支 `bugfix/ANIC-10-client-theme-polling-a11y-hardening`）完成客户端主题令牌、轮询并发、ARIA/输入可访问性、API 错误映射与跨站判定、配置 Proxy 引用探测、客户端 loader 样式复用加固；Issue #8（PR #9 合入 `main` @ `610b511`）与 Issue #5（PR #6 合入 `main` @ `9c2b819`）的侧栏入口/全局面板继续有效；不触碰默认 `~/.dsh`。
5. 真实模型会话相关 S5-3/4/5/6/7 仍需用户配置模型 Key 后做端到端验证；向量 lane 仍为注入式可选实现（宿主无 embedding 端口，默认 none 并诚实标 `degraded:vector`）；`engines.dsh` 只设下界、不设上界，能力探测失败一律 fail-soft。

## 版权与来源声明

本卷是原创研究与设计文档。文中引用的 `dsh-plugin-git-dev-kb` 与 `dsh-plugin-dev-kb` 仅用于事实核对与模式对标，未复制其受版权保护的代码或文档正文。用户点名的四个上游仓库——`chancelu/dsh-llmwiki`、`detpecca/LLM-Wiki`、`detpecca/dsh-llm-wiki`、`htcqp802/dsh-knowledge-base`——均为 MIT 许可：01–05 号文档只做机制分析与设计映射，未复制源码；未来如移植其中的纯函数，必须在 `NOTICE`、`PROVENANCE.md` 与源文件头保留原版权与许可声明。客户端只读工作台与 `dsh-client-loader` 为原创实现，不照搬上游前端代码。不复制任何 AGPL 仓库（如前序研究提到的 `Soren-ABT/dsh-knowledge`）的代码。