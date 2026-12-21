---
title: 文档中心
doc_id: docs-index
status: current
version: 0.3.0
updated: 2026-12-21
owner: research
source_of_truth:
  - docs/doc-manifest.json
derived_from: []
---

# 文档中心

> 本目录是 `dsh-anic-wiki` 研究卷与开发文档集的唯一入口。阅读顺序：**研究（为什么这么设计）→ 需求（做什么/验收标准）→ 总体设计 → 详细设计（含数学模型）→ 开发指南 → 测试计划 → 发布流程 → 决策记录**。
>
> 当前状态（文档集 0.3.0 / 包版本 0.3.0）：**Issue #44 知识库分页学习阅读器、DSH 宿主模型学习辅助与内置离线知识种子**——`GET /api/anic-wiki/kb?kb=&limit=&page=&docPage=` 页面/文档独立分页（`limit` 1..50、缺省 20，越界夹到末页，返回 `pagination.pages/documents` 并保留旧字段）；安全 `MarkdownLite` 页面阅读器（零 `innerHTML`、仅 http(s) 链接、标题大纲/统计/上下页，无写入/审批/删除控件）；新增只读 `GET/HEAD /api/anic-wiki/kb/document?kb=&docId=&page=&limit=` 证据块分页阅读器（`limit` 1..10、块裁剪 ≤6000 字符、不返回 `sourcePath`/`sha256`、`invalid_doc_id` 400/`document_not_found` 404）与文档上下篇切换；新增不落盘受控 `POST /api/anic-wiki/kb/study`（同源 + `x-anic-wiki-request: 1` + JSON + ≤16 KiB 守卫；白名单 `targetType/kbId/pageId|docId/action/question`；`<untrusted-data>`/`<user-question>` JSON 包裹且两类边界标签统一转义为 `[tag]`；经 `HostLlmAdapter.complete` `ctx.get("llm")` + 默认模型 `purpose="anic-wiki-study"`，外置 AbortSignal + 20s 超时，503/504/502 映射，输出 ≤8000 字符 + `output_truncated` + 核验提示，不落盘/不写知识库/不调工具）；新增 `DocumentSourceType="offline"` 与 8 篇 Java/DSH 官方学习摘要（4+4）启动时确定性 `docId`/`replace:true` 幂等导入 `general` 库（单篇失败隔离并标 `offline_seed` 降级，可被 `awiki_search`/宿主召回检索，不新增 UI 写入口）；客户端新增 `MarkdownLite`/`KnowledgeBaseDocumentViewer`/`StudyAssistant`/`KnowledgeBaseLists`/`use-kb-study`/`api-errors` 并拆分 `KnowledgeBasePanel`；旧 Host 缺 `pagination`/`kbDocument`/`kbStudy` 时优雅降级；`engines.dsh` 保持仅下界无上界；client raw 预算 176→200 KiB（204,800 B）且 gzip 门禁 ≤50 KiB（51,200 B）；SRS 新增 FR-39/FR-40/FR-41、验收新增 UC-21、追溯矩阵 FR-01..FR-41/M13/R-24、新增 ADR-009（文档集 30 份）。验证与发布闭环见 [开发指南 §1](04-开发/01-开发指南.md) 与 [宿主冒烟记录](05-测试/宿主冒烟记录.md) §2.25。

> 上一轮状态（文档集 0.2.9 / 包版本 0.2.9）：**Issue #42 热更新、完整生命周期与协作取消闭环**——`src/index.ts`/`dist/host.js` 严格四导出（`name/inject/Config/apply`）并由 `check-build` 白名单校验；新增 `src/host/runtime-lifecycle.ts`（`RuntimeLifecycle` active→draining→drained、在途追踪、排空拒绝 `AW_DEGRADED(degraded:true)`、宿主预中止 `AW_DEGRADED(degraded:false)`、`withSignal` 合并 `exec.signal` 与卸载 AbortSignal、幂等 `drain(5000ms)`、`createRuntimeCleanup` 逆序逐项 await disposer→session→worker→drain→observability→errorBook→index，单阶段失败仅 warn）；`createRuntime` 装配失败按同一 cleanup 链回滚；`SessionIntegration` `pendingSteps`/`disposed` 检查使卸载中 pre-step 透传且快照空串；新增 `src/host/prompt-context.ts` fail-soft 注册/释放提示段；新增 `src/engines/import-signal.ts` 将取消信号下沉到 `fs.readFile`、`context.web.fetch` 与 subprocess（中止返回 `cancelled` 并终止子进程）；新增 `host-surface`（4）、`runtime-lifecycle-cleanup`（2）、`import-signal-prompt`（2）、`lifecycle-hot-reload`（4），扩展 `subprocess-import`（2）；`engines.dsh` 保持无上界，同 ctx 热重载无重复注册/监听/路由/提示段泄漏且索引数据持久化；SRS 新增 FR-38、验收新增 UC-20、追溯矩阵 FR-01..FR-38/M12/R-23 并修正 M11 为 PR #41。验证基线：`pnpm run verify` 17 道门禁全绿；测试 68 文件 365 项通过 + 基准 1 项跳过（共 69 文件 / 366 项）；覆盖率 93.14/82.56/97.08/95.91；`vp check` 265 文件 0 告警；`dist/host.js` 479,041 B、`dist/host.d.ts` 848 B、`dist/client.js` 170,068 B（预算 180,224 B=176 KiB，gzip 41,418 B ≤50 KiB）；构建产物沙箱探针 7/7 与隔离真实 DSH `0.3.0-rc.4` + 无头 Chrome 真机探针 17/17 通过（见 [宿主冒烟记录](05-测试/宿主冒烟记录.md) §2.24）。 发布闭环：PR #43（`Closes #42`）rebase 合并 `main` `b5fdab2`，合并后 `main` 上 `pnpm run verify` 17 道门禁全绿且 `pnpm run smoke:git-install` 通过（`ok git-hosted install @b5fdab2 skipped build scripts and shipped prebuilt dist`）；annotated tag `v0.2.9`（tag 对象 `337dccc`）发布 [GitHub Release v0.2.9](https://github.com/xuanyuanchumo/dsh-anic-wiki/releases/tag/v0.2.9)（资产 `dsh-anic-wiki-0.2.9.tgz` 250,429 B / SHA-256 `520efdfc57a907c264a90a2509bcb69397c3f6df6f53737fddf534accc61d911` + `SHA256SUMS` 90 B）；全新隔离 `DSH_HOME` 的 `sb-verify` profile 执行 `dsh plugin --profile sb-verify add github:xuanyuanchumo/dsh-anic-wiki#v0.2.9` 成功（`+ dsh-anic-wiki 0.2.9`，安装三件套 `dist/` SHA-256 与仓库逐字节一致：`host.js` 479,041 B `374715549f34833f2d1bb0f61228a83596544910a5f9692b7bc34d340c1a9ab3`、`host.d.ts` 848 B `4507bafd79c35f21cad9d1f08b4e0f244b4faebb629d946ea844f3e08d0f66b7`、`client.js` 170,068 B `8e8aaf1455a252f104f0636c7b7a6f732ebe893f162a640415dd0f71270721b1`；`--dump-config` 退出 0 含 3 处 `dsh-anic-wiki`）；CI main success、Publish tag skipped（未配置 `NPM_PUBLISH_ENABLED`）。

> 上一轮状态（文档集 0.2.8 / 包版本 0.2.8）：**Issue #40 会话工作区根感知与复盘作用域闭环**——新增 `src/host/session-workspace.ts`（仅从宿主可信 `exec.agent.session.header.cwd` 提取并 `realpath`+目录校验，单调调用 `FileGuard.addRoot` 授予只读根，记录 `currentDir()`，非法/缺失回退运行时 cwd）；`awiki_import` 相对路径、`awiki_compile({workspaceBaseline:true})`（`workspaceSource`/`workspaceName`）与 `awiki_lint` 基线按当前 exec 会话工作区解析，健康基线探测使用最近会话工作区；`awiki_compile({sessionReview:true})` 仅在 `workspace.source==="session"` 时按 `SessionHeader.cwd` 过滤复盘窗口（`workspaceScoped`/`sessionsExcludedByWorkspace`），并排除 `origin=subagent|side` 与 `delegationDepth>0` 历史子代理，缺 `cwd` 历史会话保留兼容；输出不含绝对路径/原始会话 ID；宿主 `engines.dsh` 保持无上界，旧 Host/partial mock fail-soft；SRS 新增 FR-37（并更新 FR-25/FR-33/FR-36），验收新增 UC-19，追溯矩阵 FR-01..FR-37、M11、R-22，版本 `0.2.8`。验证基线：`pnpm run verify` 17 道门禁全绿；测试 64 文件 352 项通过 + 基准 1 项跳过（共 65 文件 / 353 项）；覆盖率 93.13/82.6/97.05/95.92；`vp check` 258 文件 0 告警；`dist/host.js` 467,943 B、`dist/host.d.ts` 41,751 B、`dist/client.js` 170,068 B（预算 180,224 B=176 KiB，gzip 41,418 B ≤50 KiB）；构建产物沙箱探针 8/8、隔离真实 DSH `0.3.0-rc.4` + 无头 Chrome 真机探针 17/17 通过（宿主冒烟记录 §2.23）。发布闭环：PR #41（`Closes #40`）rebase 合并 `main` `b373133`，annotated tag `v0.2.8`（远端 tag 对象 `fec4336`）与 GitHub Release https://github.com/xuanyuanchumo/dsh-anic-wiki/releases/tag/v0.2.8 ；资产 `dsh-anic-wiki-0.2.8.tgz` 256,693 B / SHA-256 `0c51276f07300f0d9006b11991d8528d99eac6065d02141dd3f633e1829227f1`、`SHA256SUMS` 90 B；全新隔离 `sb-verify` profile 从 GitHub tag 直装成功（版本 0.2.8，`dist/host.js` 467,943 B SHA-256 `416a369cc7257b1468b51f6d9040f17a62603d3f4ad1d43f9e72838455a25a89`、`dist/host.d.ts` 41,751 B SHA-256 `6895025e4b1f2c1577dfd716daff425bd5b47a6fd21ccc5ca78692ea379dae3c`、`dist/client.js` 170,068 B SHA-256 `8e8aaf1455a252f104f0636c7b7a6f732ebe893f162a640415dd0f71270721b1` 与 tarball 逐字节一致，`--dump-config` 3 处 `dsh-anic-wiki`）；CI main success、Publish tag skipped。

> 当前状态（文档集 0.2.7 / 包版本 0.2.7）：**Issue #38 健康巡检只读工作台闭环、响应式/触控 UX 与边界加固**——新增只读 `GET/HEAD /api/anic-wiki/health?kb=` 与 `HealthOverviewDto`（按库先过滤再巡检、标题/详情/ID 裁剪 ≤160/≤260/≤64、列表 ≤20、剥离完整基线哈希/文档路径/正文），工作台扩为 7 页签（状态/健康/知识库/检索/召回/提案/设置），健康页支持范围筛选、摘要卡、基线漂移卡（查看项目知识库）、三类只读候选清单与「查看页面」跳转只读页面查看器，懒加载/错误重试/刷新失败保留旧数据、无写入/审批/删除控件；窄屏（≤640px）页签横向滚动与 `pointer: coarse` 最小触控高度 36–38px；边界加固：`import-web.ts` 补拦截 IPv6 特殊用途段并剥离未闭合隐藏标签（script/style/noscript/template/svg/head），`session-review-service.ts` 排除 `origin=side` 保留 `origin=rewind`，抽出 `page-types.ts` 解除 DTO 循环依赖；SRS 新增 FR-36、UC-18，版本提升至 `0.2.7`。当前基线：`pnpm run verify` 17 道门禁全绿；测试 63 文件 345 项通过 + 基准 1 项跳过（共 346 项）；覆盖率 93.13/82.31/97.05/95.92；`dist/host.js` 463,234 B、`dist/host.d.ts` 40,665 B、`dist/client.js` 170,068 B（预算 180,224 B=176 KiB，gzip 41,418 B ≤50 KiB）；构建产物沙箱探针与隔离真实 DSH `0.3.0-rc.4` + 无头 Chrome 探针见 [宿主冒烟记录](05-测试/宿主冒烟记录.md) §2.22。

> **Issue #30 编译完整性、导入保护与知识库只读页面查看**——新增 `unseen_overwrite` 已有来源覆盖校验、显式 `relatedPageIds` 自/缺失/跨库严格拒绝、显式 `chunkIds: []` 拒绝与 `compileFromChunks` 超 12/缺失片段严格校验、原始 frontmatter 校验（缺字段/类型/pageId 与文件名一致性/重复 pageId `index_inconsistent`）与 `parseFrontmatter` 分隔空行修复（`contentHash` 基线一致、Vault 提交页面 lint-clean）、导入内容变化 + `replace=false` 换库仍拒绝、`ErrorBookStore.add` 重开 closed 条目、只读 `GET/HEAD /kb/page`（20000 字符截断、50 项×200 字符元数据、无 `sourcePath`、`invalid_page_id`/`page_not_found`/`unknown_kb`）与知识库页 `KnowledgeBasePageViewer`（无编辑控件/无 emoji/失败保留旧详情），并拆出 `vault-page-format.ts`/`console-page.ts`/`web-body.ts`/`KnowledgeBasePageViewer.tsx`/`kb-view-meta.ts` 全部满足 `src/**` ≤400 行门禁。研究卷（7 篇 + 8 篇 ADR）与文档集（需求 2、总体设计 2、详细设计 3、开发 1、测试 3、发布 1、文档中心 1、决策 8，manifest 共 29 份）已按 **TS + React + Vite + Vitest + Vite+** 技术栈与数学模型升级，并完成多知识库分型、无表情现代化前端、受控设置、Issue #24 补齐迭代、Issue #26 模型切换/设置页布局回归修复及 Issue #28 LLM Wiki 编译与知识库闭环（`wrapClientBundle` 原样嵌入打包代码、模型选项 `JSON.stringify([provider, model])` 二元组编码与严格解码、提供方默认/目标默认 effort 语义、`.panel`/`.subtle` 不收缩且 footer 带分隔与换行保护；真实桌面 profile 副本隔离沙箱无头 Chrome 验证设置页 footer 最大滚动完整可见与 `deepseek-account/deepseek-flash`、`deepseek-web/deepseek-reasoner` 双模型 UI 切换成功并落盘，见 [宿主冒烟记录](05-测试/宿主冒烟记录.md) §2.16）（[ADR-007](07-决策/ADR-007-多知识库分型与无表情现代前端.md)、[ADR-008](07-决策/ADR-008-受控设置与宿主设置分区.md)、[06 号研究](01-研究/06-多知识库分型与宿主入口能力差异.md)）：内置 `general/experience/project` + 配置扩展 `knowledgeBases.custom[]`（≤16）贯穿配置、Vault/SQLite（v2 幂等迁移）、导入、编译、召回、自动捕获目标库/捕获模式（`off` → `skipped:kb_capture_off`）、五个工具、只读 `/search?kb=` 与 `StatusDto.knowledgeBases`；前端以内联 SVG `Icon` 替代所有 emoji/符号图标（含 `github/external/plus/trash`），拆分 `chrome.module.css`/`status-panel.module.css`/`kb-panel.module.css`/`console-panel.module.css`/`settings-panel.module.css`/`workbench.module.css`，工作台扩为 **6 页签**（状态/知识库/检索/召回/提案/设置）；知识库详情页顶部 hero 卡片（`aria-label="知识库顶部卡片"`）含 GitHub 仓库/问题反馈外链（`src/shared/project-info.ts` 单一来源）、版本 chip、知识库/文档/页面统计与每类显示条数选择，下方支持切库/徽标/页面与文档清单/无路径泄露；设置页支持配置本地校验与最小 diff 保存（revision 409 冲突）、自定义知识库列表的名称/说明/捕获模式编辑、新增与移除（严格校验不截断、`kb_in_use` 引用保护、移除回退 `general`）、模型切换降级提示与「刷新模型目录」/模型说明、治理反馈（提交仅回显 16 位 `noteHash` 不回显原文、进程内「反馈记录」历史列表可刷新、GitHub Issues 外链）；宿主原生设置分区 `settings.section`/`settings.section.icon`（`Anic Wiki 知识库设置`，`surface="settings"` 初始设置页）；受控写仅限 `POST /config`（含 `knowledgeBases.custom` 整表替换）、`POST /model`、`POST /feedback`，新增只读 `GET /feedback?limit=`（仅 `kind/targetId/noteHash/createdAt`，缺失服务 503 `feedback_unavailable`），写路由同源 + `x-anic-wiki-request: 1` + `application/json` + 16 KiB + 字段白名单 + 乐观锁，知识内容保持只读；Issue #18 已补齐状态页配置摘要/徽标、召回/提案知识库筛选、切换范围失败清旧结果、编年史按库隔离、自动编译跨库 slug 消歧、输入净化与 `kbIds=[]` 统一语义；明确 `conversation.view`/`main`/`sidebar.panellist`/`settings.section` 四入口能力差异与旧宿主 fail-soft。Issue #28 补齐 LLM Wiki 编译与知识库闭环：仅 `docId` 自动取前 12 片段、仅 `summary` 缺省 `type=query`、确定性拆条 ≤12（单条 ≤180、摘要兜底 240）、正文 `[kb:docId#chunkId]` 与 `sources[]` `docId#chunkId@hash16`、同库自动选页 k≤5 且 LLM 审稿仅用选中关联页、显式 `title/type/aliases/tags/relatedPageIds` 与输入边界拒绝、编译期注入索引校验 `stale_source`、`ErrorBookStore.resolve` 复验关闭确定性条目（`awiki_lint(fix=true)` 仅补章节占位并逐条 `openConstraint`）、`HostLlmAdapter` 透传 `reasoningEffort` 且 `finish.reason.kind=error/aborted` 按失败回退、`useLlm=true` 禁用时 `degraded+llmReason:"llm_disabled"`。真实 DSH `0.3.0-rc.4` 沙箱、隔离安装与真机探针记录见 [宿主冒烟记录](05-测试/宿主冒烟记录.md) §2.4/§2.6/§2.7/§2.8/§2.9/§2.10/§2.11/§2.13/§2.14/§2.15/§2.16/§2.17/§2.18；实现状态、验证数字与剩余 S5 项见 [开发指南 §1](04-开发/01-开发指南.md)。**当前验证基线（2026-12-20，包版本 0.2.5）**：`pnpm run verify` 17 道门禁全绿；测试 56 文件 305 项通过 + 基准 1 项跳过（共 57 文件 / 306 项）；All files 覆盖 93/83.28/97.29/95.61；`vp check` 237 文件 0 lint/type 告警；`dist/host.js` 427,450 B、`dist/host.d.ts` 39,323 B、`dist/client.js` 153,099 B（阈值 153,600 B）；真机双探针（Issue #24）覆盖既有 6 页签/知识库页/设置页/写路由安全矩阵/宿主设置分区无回归，以及顶部 GitHub/问题反馈卡片、自定义知识库 API/UI 增改移除回退与 `kb_in_use`/`invalid_patch`/`unknown_kb`、反馈提交与历史列表/`GET /feedback` 脱敏结构、模型目录刷新（`ERRORS` 仅预期负向 4xx 资源日志、stderr 空）；Issue #26 真机桌面 profile 副本沙箱 UI 验证设置页 footer 最大滚动 `overlap=false`/可见/底部留白 30px 与双模型 UI 切换成功、读回一致并持久化到沙箱 `cordis.patch.yml`（`ERRORS=[]`）；历史 PR #17 合并 `8895e8a`、PR #19 合并 `0630972`、PR #21 合并 `33cbad4`；Issue #22 PR #23 以 rebase 合并为 `bf44aac`；已发布 annotated tag `v0.1.0` 与 GitHub Release（[v0.1.0](https://github.com/xuanyuanchumo/dsh-anic-wiki/releases/tag/v0.1.0)，附 tarball 与 `SHA256SUMS`，全新隔离 `sb-verify` profile GitHub 直装通过；npm 因未配置 `NPM_PUBLISH_ENABLED` 暂未发布）；本轮 Issue #24 已完成发布：分支 `feature/ANIC-24-kb-settings-feedback-completion` 提交 `52cf562` + `873940d` 经 PR #25（`Closes #24`）rebase 合并 `main` `6eeef8b` + `e6eb94d`；合并后 `main` 上 `pnpm run verify` 17 道门禁全绿且 `pnpm run smoke:git-install` 通过（`ok git-hosted install @e6eb94d skipped build scripts and shipped prebuilt dist`）；文档提交 `da1ddc8` 上创建 annotated tag `v0.2.0` 并发布 [GitHub Release v0.2.0](https://github.com/xuanyuanchumo/dsh-anic-wiki/releases/tag/v0.2.0)（tarball `dsh-anic-wiki-0.2.0.tgz` 187,958 B、SHA-256 `5f77e18b78faa3e916d025147bd45f2e54602958c92f7847fa243998e6aa0af6` + `SHA256SUMS`），全新隔离 `DSH_HOME` 的 `sb-verify` profile 执行 `dsh plugin add github:xuanyuanchumo/dsh-anic-wiki#v0.2.0` 成功（`+ dsh-anic-wiki 0.2.0`、`--dump-config` 退出 0、含 3 处 `dsh-anic-wiki`）；`CI`（main `da1ddc8`）success，`Publish` skipped（未配置 `NPM_PUBLISH_ENABLED`），npm 暂未发布；Issue #26/v0.2.1 发布流程已完成：PR #27（`Closes #26`）rebase 合并 `main` `96e0d35`，文档提交 `5d4f4f9` 上创建 annotated tag `v0.2.1`（tag 对象 `f94cdbd`）并发布 [GitHub Release v0.2.1](https://github.com/xuanyuanchumo/dsh-anic-wiki/releases/tag/v0.2.1)（tarball `dsh-anic-wiki-0.2.1.tgz` 191,116 B、SHA-256 `972aecad5cf6dedf4113efeebc3ac3df5397cf1322eb49f04218d74455c3f456` + `SHA256SUMS`），全新隔离 `sb-verify` profile 的 GitHub 直装复验成功（`ADD_EXIT=0`、`+ dsh-anic-wiki 0.2.1`、`--dump-config` 退出 0 含 3 处 `dsh-anic-wiki`），`CI`（main `5d4f4f9`）success、`Publish` skipped（未配置 `NPM_PUBLISH_ENABLED`）；证据见宿主冒烟记录 §2.15/§2.16。Issue #28/v0.2.2 发布流程已完成：分支 `feature/ANIC-28-compile-kb-closure` 提交 `daf2681` 经 PR #29（`Closes #28`）rebase 合并为 `main` `511960d`，合并后 `main` 上 `pnpm run verify` 17 道门禁全绿且 `pnpm run smoke:git-install` 通过（`ok git-hosted install @511960d skipped build scripts and shipped prebuilt dist`）；在 `511960d` 上创建 annotated tag `v0.2.2` 并发布 [GitHub Release v0.2.2](https://github.com/xuanyuanchumo/dsh-anic-wiki/releases/tag/v0.2.2)（tarball `dsh-anic-wiki-0.2.2.tgz` 197,628 B、SHA-256 `b41733344850b82d578e50af8249265a7aeb8bd145e679ed2f9209ce8dbdf598` + `SHA256SUMS`），全新隔离 `sb-verify` profile 的 GitHub 直装复验成功（`+ dsh-anic-wiki 0.2.2`、安装的 `dist/` 三件套与仓库一致、`--dump-config` 退出 0 含 3 处 `dsh-anic-wiki`），`CI`（main `511960d`）success、`Publish` skipped（未配置 `NPM_PUBLISH_ENABLED`）；证据见宿主冒烟记录 §2.17。Issue #30/v0.2.3 发布流程已完成：分支 `feature/ANIC-30-kb-compile-integrity` 提交 `1228e1a` 经 PR #31（`Closes #30`）rebase 合并为 `main` `a050085`，合并后 `main` 上 `pnpm run verify` 17 道门禁全绿且 `pnpm run smoke:git-install` 通过（`ok git-hosted install @a050085 skipped build scripts and shipped prebuilt dist`）；在 `a050085` 上创建 annotated tag `v0.2.3`（tag 对象 `d0f56af`）并发布 [GitHub Release v0.2.3](https://github.com/xuanyuanchumo/dsh-anic-wiki/releases/tag/v0.2.3)（tarball `dsh-anic-wiki-0.2.3.tgz` 204,581 B、SHA-256 `eb287159cd4af57c52624824d3ebeccc011bf3105fa3ceec2088263b220510c0` + `SHA256SUMS`），全新隔离 `sb-verify` profile 的 GitHub 直装复验成功（`+ dsh-anic-wiki 0.2.3`、安装的 `dist/` 三件套 SHA-256 与仓库一致、`--dump-config` 退出 0 含 3 处 `dsh-anic-wiki`），`CI`（main `a050085`）success、`Publish` skipped（未配置 `NPM_PUBLISH_ENABLED`）；证据见宿主冒烟记录 §2.18。

> **Issue #30 沙箱与真机验证（2026-12-20，v0.2.3）**：构建产物沙箱探针验证 `version="0.2.3"`、`tools=10`、编译严格校验（显式 `chunkIds: []`/自身 `relatedPageIds`/缺失 `relatedPageIds` 均 `AW_BAD_REQUEST`）、导入内容变化 + `replace=false` 换库仍拒绝、原始 frontmatter lint 检出缺 frontmatter/pageId 与文件名不一致/重复 pageId，且健康 Vault 页面 lint-clean；隔离真实 DSH `0.3.0-rc.4` 全新 `sb-ui` profile + 无头 Chrome 验证知识库页「查看页面」只读查看器（标题/类型/pageId/标签/正文/无编辑控件/仅关闭按钮/无 emoji）、`GET /kb/page` 200 且无 `sourcePath`、`invalid_page_id` 400/`page_not_found` 404/`unknown_kb` 400、HEAD 200 空体、关闭后移除，浏览器 `ERRORS` 仅预期负向 4xx 资源日志、stderr 无插件错误（见 [宿主冒烟记录](05-测试/宿主冒烟记录.md) §2.18）。

> **Issue #34 / 文档集 0.2.5（2026-12-20）**：来源类型化最后一公里——`GET /search?sourceType=`（`all`/空=不过滤、非法 400 `invalid_source_type`）、`/kb` 文档项 `sourceType`、工作台检索页来源类型筛选/来源范围/来源行与知识库文档清单来源徽标；SSRF 加固——完整 IPv6 8 分组解析（IPv4-compatible/mapped 十六进制/NAT64/6to4/Teredo/文档/链路本地/站点本地/ULA/组播）并补全非公网 IPv4 段，修复 `[::ffff:7f00:1]` 绕过；研究卷 07 Phase 2C 基线漂移——`health.baselineDrift`（`not_imported|unchanged|changed` + `affectedPageIds`）、`awiki_lint` 漂移提示与 `awiki_compile({workspaceBaseline:true})` 的 `changed/affectedPageIds` 回报；SRS FR-32 修正适用性参数适用范围并补 ⑦⑧ 条款；版本提升至 `0.2.5`。17 道门禁全绿；构建产物沙箱探针 18/18 与隔离真实 DSH `0.3.0-rc.4` 全新 `sb-ui` profile + 无头 Chrome 真机探针 17/17 通过（来源类型下拉筛选/来源范围摘要/来源行/空结果来源范围、知识库文档来源徽标、`/search?sourceType=` 与 `invalid_source_type`、`/kb` 文档 `sourceType` 无泄漏、基线 `not_imported→unchanged→changed→unchanged` 闭环、SSRF 7 个受限地址 `AW_PATH_DENIED`、无 emoji、无运行时异常、stderr 无插件错误；见 [宿主冒烟记录](05-测试/宿主冒烟记录.md) §2.20）。已完成发布：PR #35（`Closes #34`）以 rebase 合并 `main` `a1911d4`，annotated tag `v0.2.5`（tag 对象 `3fa7e52`）发布 [GitHub Release v0.2.5](https://github.com/xuanyuanchumo/dsh-anic-wiki/releases/tag/v0.2.5)（`dsh-anic-wiki-0.2.5.tgz` 233,430 B、SHA-256 `fdd1259383b99a8bfc30de388de1ae4325a9b70c6b53dc117639af9f61f4a70e` + `SHA256SUMS` 90 B），全新隔离 `sb-verify` profile 的 GitHub 直装复验通过（`+ dsh-anic-wiki 0.2.5`、安装三件套 `dist/` SHA-256 与仓库一致、`--dump-config` 退出 0 含 3 处 `dsh-anic-wiki`），`CI`（main `a1911d4`）success、`Publish` skipped（未配置 `NPM_PUBLISH_ENABLED`）。

> **Issue #32 / 文档集 0.2.4（2026-12-20）**：知识演进五条愿景的审计与首期落地——研究卷 07 给出五条愿景（多来源摄入/项目事实基线/会话经验复盘/适用性版本 as-of 治理/Wiki 健康巡检）的现状评估、取舍与分期；首期实现来源类型化元数据与网页摄入（证据 schema v3、`documents.source_type/source_meta`、宿主可选 `ctx.web.fetch` 包装、manifest 无 network scope、`CAPABILITIES=13(webFetch)`）、项目事实基线（`awiki_compile({workspaceBaseline:true})` 扫描工作区并经审批编译）、适用性/版本/as-of 硬过滤+软降权（`appliesTo/validFrom/validUntil/supersededBy`）与 Wiki 健康巡检（`awiki_lint` 返回 `health`，仅报告不改页）及只读页面「适用范围/生命周期」展示；Vision 3 会话复盘提案生成器延后至 Phase 2（保留单轮捕获与人工审批）。文档集 29 份（研究 7 + ADR 8 + 需求 2 + 总体设计 2 + 详细设计 3 + 开发 1 + 测试 3 + 发布 1 + 文档中心 1 + 决策索引 1）。已于 2026-12-20 随 PR #33（`Closes #32`）合并 `main` `5206837` 并发布 [GitHub Release v0.2.4](https://github.com/xuanyuanchumo/dsh-anic-wiki/releases/tag/v0.2.4)（全新隔离 `sb-verify` GitHub 直装复验通过，详见宿主冒烟记录 §2.19）。

## 1. 文档链与导航

### 1.1 开发文档集（实现依据）

| 阶段 | 文档 | 状态 | 版本 |
| ---- | ---- | ---- | ---- |
| 需求 | [需求规格说明](01-需求/01-需求规格说明.md)（FR-01..FR-41、NFR、去糟粕清单） | current | 0.3.0 |
| 需求 | [验收用例与场景](01-需求/02-验收用例与场景.md)（UC-01..UC-21、金标 fixture） | current | 0.3.0 |
| 总体设计 | [总体架构设计](02-总体设计/01-总体架构设计.md)（分层、Client 层、组件、端口、配置、构建流水线、生命周期） | current | 0.3.0 |
| 总体设计 | [数据与存储设计](02-总体设计/02-数据与存储设计.md)（类型化数据结构、证据库/Vault/提案/队列/Error Book/观测/迁移） | current | 0.3.0 |
| 详细设计 | [宿主集成与契约设计](03-详细设计/01-宿主集成与契约设计.md)（`dist/host.js` 入口、激活序列与清理、pre-step、context、session、审批、工具、错误码、客户端稳定组件与 entry inject hooks、设置分区、只读 API 与受控写） | current | 0.3.0 |
| 详细设计 | [核心算法与工具设计](03-详细设计/02-核心算法与工具设计.md)（切块、检索、RRF、预算、捕获、编译校验、脱敏、工具行为） | current | 0.3.0 |
| 详细设计 | [数学模型与算法规格](03-详细设计/03-数学模型与算法规格.md)（记号、TS 数据结构、公式、不变量、定理、复杂度、数值边界） | current | 0.3.0 |
| 开发 | [开发指南](04-开发/01-开发指南.md)（TS/Vite+ 仓库结构、`vite.config.ts`、WP-01..WP-10、17 道门禁、S5 沙箱） | current | 0.3.0 |
| 测试 | [测试计划与用例矩阵](05-测试/01-测试计划与用例矩阵.md)（Vitest 分层、数学不变量/client-bundle/ui-api/设置写路由、45+10 验收 ID、UC-14..UC-21、FR-29..FR-41、S5-9） | current | 0.3.0 |
| 发布 | [发布流程与检查清单](06-发布/01-发布流程与检查清单.md)（双轨版本、`dist/` 发布物、`dsh.client`、pnpm CI、检查清单、回退、NOTICE 模板） | current | 0.3.0 |

### 1.2 研究卷与决策（设计依据）

| 阶段 | 文档 | 状态 | 版本 |
| ---- | ---- | ---- | ---- |
| 入口 | [README.md](../README.md)、[文档中心](README.md) | current | 0.3.0 |
| 研究 | [01 · 质量属性研究](01-研究/01-质量属性研究.md) | current | 0.3.0 |
| 研究 | [02 · 参考对标与宿主契约](01-研究/02-参考对标与宿主契约.md) | current | 0.3.0 |
| 研究 | [03 · 开发与发布工作流规范](01-研究/03-开发与发布工作流规范.md) | current | 0.3.0 |
| 研究 | [04 · 追溯矩阵与路线图](01-研究/04-追溯矩阵与路线图.md) | current | 0.3.0 |
| 研究 | [05 · 上游源码解剖与整合方案](01-研究/05-上游源码解剖与整合方案.md) | current | 0.3.0 |
| 研究 | [06 · 多知识库分型与宿主入口能力差异](01-研究/06-多知识库分型与宿主入口能力差异.md) | current | 0.3.0 |
| 研究 | [07 · 知识演进与多源治理愿景评估](01-研究/07-知识演进与多源治理愿景评估.md) | current | 0.3.0 |
| 决策 | [ADR-001 双平面分治与单裁决器](07-决策/ADR-001-双平面分治与单裁决器.md) | current | 0.3.0 |
| 决策 | [ADR-002 证据存储可插拔与降级可见](07-决策/ADR-002-证据存储可插拔与降级可见.md) | current | 0.3.0 |
| 决策 | [ADR-003 可观测性双通道与隐私边界](07-决策/ADR-003-可观测性双通道与隐私边界.md) | current | 0.3.0 |
| 决策 | [ADR-004 编译写入两阶段审批](07-决策/ADR-004-编译写入两阶段审批.md) | current | 0.3.0 |
| 决策 | [ADR-005 TypeScript、React 与 Vite+ 统一工具链](07-决策/ADR-005-TypeScript与React工具链.md) | current | 0.3.0 |
| 决策 | [ADR-006 客户端双入口：会话页签与左侧栏全局面板](07-决策/ADR-006-客户端双入口与左侧栏全局面板.md) | current | 0.3.0 |
| 决策 | [ADR-007 多知识库分型与无表情现代前端](07-决策/ADR-007-多知识库分型与无表情现代前端.md) | current | 0.3.0 |
| 决策 | [ADR-008 受控设置与宿主设置分区](07-决策/ADR-008-受控设置与宿主设置分区.md) | current | 0.3.0 |
| 决策 | [ADR-009 知识分页学习阅读器与离线知识种子](07-决策/ADR-009-知识分页学习阅读器与离线知识种子.md) | current | 0.3.0 |

> 说明：文档链按阶段组织（`01-研究`、`01-需求`、`02-总体设计`、`03-详细设计`、`04-开发`、`05-测试`、`06-发布`、`07-决策`）。实现期产生的 `宿主冒烟记录.md`、`基准记录.md`、`发布记录.md` 在首次执行时创建并登记到本页与 manifest。研究卷保留不删；实现期设计变更以“新增 ADR + 更新详细设计”方式记录。

## 2. 版本口径（双轨）

| 对象 | 来源 | 当前值 | 约束 |
| ---- | ---- | ---- | ---- |
| 文档集版本（文档轨） | `docs/doc-manifest.json.docVersion` | 0.3.0 | 每篇 frontmatter 的 `version` 与根 `README.md` 文档集版本等于该值 |
| 包版本（包轨） | `package.json.version`（当前 `0.3.0`） | `dsh-plugin.json`、`src/version.ts`、`src/contracts/constants.ts`、`CHANGELOG.md` 最新版本段与 git 标签 `vX.Y.Z` 一致；与文档轨独立，不要求相等 |
| Vault 模式版本 | 设计常量 `VAULT_SCHEMA_VERSION` | 草案 v1 | 页面 frontmatter 与索引各自带版本，独立迁移 |
| 证据库模式版本 | 代码常量 `EVIDENCE_SCHEMA_VERSION=3` | v3 | `documents.kb_id` + `source_type`/`source_meta` 新列；`open()` 幂等检测缺列并 `ALTER TABLE`（旧文档归 `file`、空 meta）后写 `PRAGMA user_version=3`；`indexHash` 纳入 `kb_id`/`source_type`/`source_meta` |
| 宿主已验证基线 | 隔离沙箱实测 | DSH Desktop `0.3.0-rc.4`（`engines.node >=24.22.3`） | 仅记录实测版本，不设 `engines.dsh` 上界 |
| 工具链基线 | ADR-005 | TypeScript strict；Vite+ 1.11.x（`vp` / Vite 8 / Vitest 4 via `vite-plus/test`）；React 19.3；pnpm 11.25.0 | 单一 `vite.config.ts`；发布只含 `dist/` |
| 上游参考基线 | 05 号文档 §2 取证表（四个 MIT 仓库的 commit） | 固定至所列 commit | 只作设计与归属参考，不作运行时依赖；UI 不照搬 |

## 3. 治理规则

1. **frontmatter 必填**：`title`、`doc_id`、`status`、`version`、`updated`、`owner`、`source_of_truth`、`derived_from`。
2. **SSOT 优先**：设计文档的 `source_of_truth` 指向代码、清单或配置文件（配置真相源 `src/contracts/config.ts`（类型）+ `src/config.ts`（Schema/默认值）+ `src/config-normalize.ts`（规范化/实时读取），共享 DTO `src/shared/ui-api.ts`，数学公式见数学模型文档）。文档与代码冲突时以代码为准，并回写文档。
3. **默认不新建文档**：优先扩展现有文档。确需新建时，先在 `doc-manifest.json` 登记，再更新本页导航表。
4. **历史靠 Git**：不建归档目录。废弃文档标 `status: legacy` 并写 `superseded_by`，不删除。
5. **确定性检查**：脚手架建立后，`scripts/check-docs.mjs` 校验 frontmatter、版本一致、文档链、相对链接与 `source_of_truth` 可达；`check-trace` 从 SRS 动态发现 `FR-\d{2}` 并校验追溯矩阵落点（当前 FR-01..FR-41）；`sync-version` 校验包轨/文档轨；代码检查统一 `vp check`（类型/Oxlint/Oxfmt）与 `vp test`（Vitest）；以上全部并入 `pnpm run verify`（17 道）。
6. **中文优先**：正文用中文；术语首次出现给英文；代码、命令、API 名保持原文；公式用标准 LaTeX（行内 `\( ... \)`，独立 `\[ ... \]`），表格内竖线写 `\lvert...\rvert` 或转义 `\|`。
7. **证据分级**：文中引用宿主行为时标证据等级——`A` 官方文档镜像、`B` 参考仓库代码或测试、`C` 本机探针、`D` 设计推断。

## 4. 按任务找文档

| 你要做的事 | 先读 |
| ---- | ---- |
| 明确要做什么、验收标准与优先级 | 需求规格说明 §3–§4（含 FR-29/FR-30/FR-31）+ 验收用例与场景（含 UC-14/UC-15/UC-16） |
| 判断方案是否成立、哪里要改 | 02 号文档 §2 方案逐条核对 + §3 宿主契约（含客户端模块） |
| 看上游怎么取长补短、为什么重接线、UI 为何不照搬 | 05 号文档 §1 结论、§5 整合架构、需求规格说明 §7 去糟粕清单、ADR-005 |
| 写算法 / 看公式 / 数据结构与不变量 | 数学模型与算法规格 + 核心算法与工具设计 + 数据与存储设计 §1.1 |
| 改架构、加模块或端口 | 总体架构设计 + 数据与存储设计 |
| 写宿主接缝、工具、错误码、客户端 Loader、只读与受控写 API | 宿主集成与契约设计（§1–§11、§12 客户端契约与受控写、§13 兼容）+ 核心算法与工具设计 §10.1 + ADR-008 |
| 开始编码、配 Vite+/门禁、做沙箱验证 | 开发指南 §2–§4 工程约定与配置、§5 工作包、§6 门禁、§7 沙箱 |
| 写测试、核对验收覆盖 | 测试计划与用例矩阵 §3–§10、验收用例与场景 |
| 发布、回退、写发布记录 | 发布流程与检查清单（含 `dsh.client` 与 `dist/` 发布物） |
| 设计或评审某个质量属性 | 01 号文档对应章节 + 04 号文档追溯矩阵（含风险 R-15/R-16） |
| 查某个 DSH 接缝的准确语义 | 02 号文档 §3 宿主契约表 + `dsh-plugin-dev-kb` 官方镜像 |
| 解释为什么这样决策 | 07-决策 下对应 ADR（001–008；客户端双入口见 ADR-006，多知识库与无表情前端见 ADR-007，受控设置与宿主设置分区见 ADR-008） |
| 看知识库分型与 DSH 入口能力差异 | 06 号研究文档（§3 全链路矩阵、§5 四入口差异、§6 残余风险）+ 宿主集成契约 §12 |

## 5. 文档变更流程

1. 方案或范围变化：先改 01 号文档的假设与验收指标，再改 04 号追溯矩阵与测试计划。
2. 宿主契约变化：在 02 号文档记录新证据等级与来源；受影响 ADR 新增而非改写。
3. 实现落地：代码合入时同步对应设计条目与 `source_of_truth`；公式/常量变化同步数学模型、核心算法与测试。
4. 提交前：`pnpm run verify` 通过，版本双轨一致，链接可达，`vp check`/`vp test` 全绿。