---
title: dsh-anic-wiki 研究卷
doc_id: root-readme
status: current
version: 0.2.0
updated: 2026-12-17
owner: research
source_of_truth:
  - docs/doc-manifest.json
derived_from: []
---

# dsh-anic-wiki · 双平面知识底座插件研究与开发文档集

`dsh-anic-wiki` 是目标插件名（可改）。目标：整合 **`dsh-llmwiki`（`chancelu/dsh-llmwiki`、`detpecca/LLM-Wiki` + `@detpecca/dsh-llm-wiki`）** 与 **`dsh-knowledge-base`（`htcqp802/dsh-knowledge-base`）** 的优点，再用 DSH 原生 API 与会话能力重接线（四份上游均为 MIT）。插件把两类知识能力合入同一个 DSH 插件：

- **证据平面（Evidence Plane）**：来源驱动的文档切块、词法检索与可选向量检索，回答“原文怎么说”。
- **编译平面（Compilation Plane）**：会话驱动的 Wiki 编译、自动捕获与 RRF 召回，回答“关于这个主题积累了什么”。
- **共享会话集成层与治理层**：统一意图路由、Token 预算裁决、写入审批、降级可见性、可观测双通道与解释面。
- **只读 React 工作台（Client 视图层）**：按 DSH Cordis 客户端契约（`apply/inject` + `ctx.slots.inject("conversation.view", …)` 两参数注册）在会话视图提供「Anic Wiki/知识库」页签，含状态/检索/召回 trace/提案四视图；支持键盘 ARIA 页签、搜索结果上限与 500 字校验、引用复制与关键词高亮、召回/提案筛选与条数上限、降级/健康告警、错误重试与配置热更新；只调用同源只读 GET API，不提供写入/审批/删除按钮。

本仓库当前处于**可运行实现（包版本 0.1.0）与文档集 0.2.0 对齐**阶段：研究卷（5 篇）+ 5 篇 ADR + 开发文档集（需求 2 + 总体设计 2 + 详细设计 3 + 开发 1 + 测试 1 + 发布 1，共 10 篇）已齐（`docVersion: 0.2.0`）；Host（`dist/host.js`，零运行时依赖）、只读 React 19 工作台（`dist/client.js`）、10 个 `awiki_*` 工具、3 个 `/awiki-*` 命令、只读 UI API、可观测双通道、17 道门禁（DSH 自带 Node 24.22.3 下全绿；27 个测试文件 127 项通过 + 基准 1 项跳过，共 28 文件/128 项）与发布元数据均已落地；模型复用宿主能力（`ctx.llm` + `agentDefaultModel` 默认模型，编译增强/审稿双门控与失败回退确定性），可选适配器经 `ctx.subprocess` 支持 docx/pdf 提取（需外部工具）并提供 none/embedding 向量 lane，另新增纯 Node DOCX 内置回退（无 pandoc/textutil 时 `builtin-docx` 提取主文档文本）；CJK 1–2 字短查询采用与 SQLite LIKE 一致的内存回退与排序（20 条金标双索引 Top5 一致，10k chunks 短查询 P95 5.681 ms）。真实隔离沙箱已完成只读 API 与 S5-9 页面渲染复验（「Anic Wiki/知识库」页签、四视图真实 API 200、0 console error）。研究卷回答“依据与为什么”，开发文档集回答“做什么、怎么做、怎么验、怎么发”；实现状态与已知差异见 [开发指南 §1](docs/04-开发/01-开发指南.md)。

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
| [01 · 需求规格说明](docs/01-需求/01-需求规格说明.md) | 产品目标、范围、FR-01..FR-28（含 FR-28 只读 React 工作台）、NFR 映射、优先级、去糟粕清单 | 产品/开发/测试 |
| [02 · 验收用例与场景](docs/01-需求/02-验收用例与场景.md) | UC-01..UC-13 端到端场景（含 UC-13 工作台）、金标 fixture、验收证据 | 测试/评审 |
| [总体架构设计](docs/02-总体设计/01-总体架构设计.md) | 系统上下文（含 Client 与构建流水线）、L0–L5 分层、组件、数据流、9 端口、配置总览（含 `ui`）、生命周期 | 架构/开发 |
| [数据与存储设计](docs/02-总体设计/02-数据与存储设计.md) | 类型化数据结构（Document/Chunk/Page/Proposal/Queue/Trace/DTO）、证据库 DDL、Vault 规范、提案、队列、Error Book、观测存储、迁移 | 开发 |
| [宿主集成与契约设计](docs/03-详细设计/01-宿主集成与契约设计.md) | `dist/host.js` 入口导出、18 步激活、host-probe、pre-step、context 快照、session/event、审批、工具 schema、错误码、客户端 Loader 与只读 API 契约 | 开发 |
| [核心算法与工具设计](docs/03-详细设计/02-核心算法与工具设计.md) | 切块、检索、页面权重与 RRF、意图路由、预算裁决、捕获、编译校验、脱敏、工具行为（与数学模型一致） | 开发 |
| [数学模型与算法规格](docs/03-详细设计/03-数学模型与算法规格.md) | 记号、TS 核心数据结构与不变量、切块/预算/检索/RRF/意图路由公式、状态机、定理与复杂度、数值编码边界 | 算法/开发/评审 |
| [开发指南](docs/04-开发/01-开发指南.md) | 仓库结构（TS/Vite+）、工程约定、`vite.config.ts` 示意、WP-01..WP-10、**17 道门禁**、S5 沙箱命令、执行版红线 | 开发 |
| [测试计划与用例矩阵](docs/05-测试/01-测试计划与用例矩阵.md) | Vitest 分层（含 jsdom 客户端）、数学不变量/客户端构建/UI API 矩阵、45+10 验收 ID 与 UC-13/FR-28 映射、S5-9、进入退出标准 | 测试 |
| [发布流程与检查清单](docs/06-发布/01-发布流程与检查清单.md) | 双轨版本策略、`package.json`/`dist/` 发布物清单、`dsh.client` 声明、CI/发布工作流（pnpm）、检查清单、回退、NOTICE/PROVENANCE 模板 | 发布 |

### 研究卷与决策（设计依据）

| 文档 | 内容 | 先读谁 |
| ---- | ---- | ---- |
| [docs/README.md](docs/README.md) | 文档中心、阅读顺序、治理规则 | 第一次进入 |
| [01 · 质量属性研究](docs/01-研究/01-质量属性研究.md) | 可观测性、扩展性、可维护性、可读性、可靠性、性能预算、安全隐私、兼容性八维设计与 45 条验收指标 | 关心“怎么做得好” |
| [02 · 参考对标与宿主契约](docs/01-研究/02-参考对标与宿主契约.md) | 附件方案逐条核对、DSH 官方契约表（含客户端模块与 React 19）、参考包模式解剖与证据索引 | 关心“依据是什么” |
| [03 · 开发与发布工作流规范](docs/01-研究/03-开发与发布工作流规范.md) | S0–S9 阶段、17 道门禁矩阵、CI/CD（pnpm + Node 24）、双轨版本纪律、红线与检查清单 | 关心“怎么交付” |
| [04 · 追溯矩阵与路线图](docs/01-研究/04-追溯矩阵与路线图.md) | 质量场景/UP/FR → 机制 → 验证追溯、ADR 台账（001–005）、风险登记（R-01..R-16）、里程碑 M0–M8、开放问题 Q1–Q13 | 关心“先做什么” |
| [05 · 上游源码解剖与整合方案](docs/01-研究/05-上游源码解剖与整合方案.md) | `chancelu/dsh-llmwiki`、`detpecca` llmwiki、`htcqp802/dsh-knowledge-base` 逐仓解剖、能力矩阵、取长补短与 DSH 原生 API 重接线 | 关心“上游怎么用” |
| [ADR-001](docs/07-决策/ADR-001-双平面分治与单裁决器.md) | 双平面分治与 `agent/pre-step` 单裁决器 | 架构决策 |
| [ADR-002](docs/07-决策/ADR-002-证据存储可插拔与降级可见.md) | 证据存储可插拔与降级可见 | 存储决策 |
| [ADR-003](docs/07-决策/ADR-003-可观测性双通道与隐私边界.md) | 可观测性双通道与隐私边界 | 观测决策 |
| [ADR-004](docs/07-决策/ADR-004-编译写入两阶段审批.md) | 编译写入两阶段审批 | 治理决策 |
| [ADR-005](docs/07-决策/ADR-005-TypeScript与React工具链.md) | TypeScript、React 与 Vite+ 统一工具链；客户端只读工作台进 v0.1；发布只含 `dist/` | 技术栈/构建决策 |

## 基线口径（2026-12-17）

| 对象 | 基线 | 说明 |
| ---- | ---- | ---- |
| 方案输入 | 用户上传《把 dsh-knowledge-base 的“精确证据检索”和 dsh-llmwiki 的“知识编译.md》 | 设计起点，不是权威契约 |
| 上游（点名的整合对象） | `chancelu/dsh-llmwiki` v0.1.1（`9fe9479`）；`detpecca/LLM-Wiki`（`dbdb8a0`）；`@detpecca/dsh-llm-wiki` v0.3.0（`2e235e6`）；`htcqp802/dsh-knowledge-base` v0.1.5（`c084a21`）；均 MIT | 源码级取证见 05 号文档；可移植但需 `NOTICE` + `PROVENANCE.md`；UI 不照搬 |
| 工程参考 | `dsh-plugin-git-dev-kb` 0.14.0（本地源码，HEAD `4e48b04`） | 工程实践、门禁与发布流程的主要参照 |
| 官方知识参考 | `dsh-plugin-dev-kb` 1.8.7（npm 包内嵌官方文档镜像与补充文档） | 宿主 API 与官方开发/发布口径的权威依据（含 client-modules/frontend/React 19 升级文档） |
| 宿主环境 | npm `@deepseek-ai/dsh` 最新版 `0.3.0-rc.3`，`engines.node = ^24.22.3 \|\| >=26.13.1` | 真机验证以实际安装版本为准；`engines.dsh` 只设下界 |
| 工具链 | TypeScript strict；Vite+ `1.11.x`（`vp` CLI、`vite` 8.x、`vitest` 4.x 经 `vite-plus/test`）；React 19.3（宿主共享 external）；pnpm `11.25.0`；Node ≥24.22.3 | 决策与替代方案见 ADR-005；门禁 `.mjs` 脚本零依赖保持 Node 22 可跑 |
| 本机探针 | Node `v22.23.2`；`node:sqlite` 可用；内存库 FTS5 建表/查询通过（带 ExperimentalWarning）；`vp 0.2.6` 已装 | 只证明能力存在，不替代桌面运行时探测；`vp`/Vitest/宿主 CLI 需 Node 24 |

## 下一步

1. 评审并确认文档集 0.2.0（重点：FR-28/UC-13、ADR-005、数学模型不变量、Q11–Q13 与需求 §7 “去糟粕”清单）；有异议处按“改文档 → 再编码”闭环回写。
2. 按 [开发指南](docs/04-开发/01-开发指南.md) 执行 **WP-01 脚手架与工具链（M1）**：`package.json`（`dependencies: {}`、`exports`、`dsh.client`）、`pnpm-lock.yaml`、`vite.config.ts`、`tsconfig*.json`、`build/plugins/dsh-client-loader.ts`、`src/index.ts`/`src/config.ts`/`src/client/index.tsx` 骨架、`dsh-plugin.json`、`cordis.patch.yml`、`LICENSE`/`NOTICE`/`PROVENANCE.md`、`skills/anic-wiki.md`、`scripts/{build,selfcheck,validate-manifest,check-build,sync-version,verify}.mjs`。
3. 执行 0.5 天 **Spike**：目标 DSH Desktop 运行时与 Node 24 CLI 探测 `node:sqlite`/FTS5、`agent/pre-step`、`systemPrompt.context`、`ctx.approval`、`ctx.jobs`、`ctx.llm`、`webServer` 与 `__ModuleLoader__`/React 版本，结论回写 02 号文档、宿主契约与 `docs/05-测试/宿主冒烟记录.md`。
4. 按 WP-02 → WP-03 → WP-04 打通最小纵切：“导入文档 → 检索 → `awiki_read` → `agent/pre-step` 注入 → `awiki_explain` 可解释 → 会话可审计”；随后进入 WP-05 观测、WP-06 捕获审批、WP-07 编译校验、WP-08 只读 React 工作台。
5. 每次工作包收口跑 `pnpm run verify`（17 道门禁）与 `pnpm run build`；M5 收口后做 S5-9 工作台验证，M6 治理收口后按 [发布流程](docs/06-发布/01-发布流程与检查清单.md) 做完整 S5 沙箱验证与 `v0.1.0` 发布评估。

## 版权与来源声明

本卷是原创研究与设计文档。文中引用的 `dsh-plugin-git-dev-kb` 与 `dsh-plugin-dev-kb` 仅用于事实核对与模式对标，未复制其受版权保护的代码或文档正文。用户点名的四个上游仓库——`chancelu/dsh-llmwiki`、`detpecca/LLM-Wiki`、`detpecca/dsh-llm-wiki`、`htcqp802/dsh-knowledge-base`——均为 MIT 许可：01–05 号文档只做机制分析与设计映射，未复制源码；未来如移植其中的纯函数，必须在 `NOTICE`、`PROVENANCE.md` 与源文件头保留原版权与许可声明。客户端只读工作台与 `dsh-client-loader` 为原创实现，不照搬上游前端代码。不复制任何 AGPL 仓库（如前序研究提到的 `Soren-ABT/dsh-knowledge`）的代码。