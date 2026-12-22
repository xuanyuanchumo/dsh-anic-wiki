---
title: ADR-005 TypeScript、React 与 Vite+ 统一工具链
doc_id: adr-005
status: current
version: 0.11.0
updated: 2026-12-17
owner: architecture
source_of_truth:
  - docs/04-开发/01-开发指南.md
  - docs/06-发布/01-发布流程与检查清单.md
  - docs/03-详细设计/01-宿主集成与契约设计.md
derived_from: [req-srs, design-architecture, design-host, dev-guide, res-workflow]
---

# ADR-005：TypeScript、React 与 Vite+ 统一工具链

- 状态：已采纳（开发阶段技术栈决策）
- 日期：2026-12-17
- 关联：需求 §5 约束、开发指南 §2–§4、宿主契约 §1/§9、发布清单 §2–§3；取代 0.1.0 文档中“源码 `.js` + JSDoc、`node --test`、`v0.1 不含 UI”的临时约定

## 背景

0.1.0 文档集把技术栈写成“ESM `.js` + JSDoc、无构建链、`node --test`、host-first 不含界面”，理由是压低依赖与发布面。项目所有者随后明确插件开发采用 **TS + React + Vite + Vitest + VitePlus** 链，要求参考 `dsh-plugin-git-dev-kb` 与 `dsh-plugin-dev-kb` 的较新规范，并把架构对齐 DSH 插件规范与软件开发规范；同时需要完善数学模型、数据结构与算法。

核对证据（2026-12-17）：

- DSH 0.3.0-rc.3 官方文档镜像说明客户端半部（`exports["./client"]`、`dsh.client`、`window.__ModuleLoader__.load({id,factory})`）是懒加载 CJS 工厂，React / React DOM / JSX runtime 由宿主共享表提供（证据等级 A：`kb/extra/subsystems/client-modules.md`、`kb/extra/upgrade-guide/react-19-client-runtime.md`、`client-module-metadata.md`）。
- 本机已安装 Vite+ CLI（`vp 0.2.6`），npm 最新 `vite-plus@1.11.0` 统一提供 Vite 8、Vitest 4、tsdown、Oxlint 与 Oxfmt，配置集中在 `vite.config.ts` 的 `build`/`pack`/`test`/`lint`/`fmt`/`run` 块（A：viteplus.dev/guide/pack 与 migrate）。
- 参考实现 `dsh-anic@0.68.0` 的客户端产物展示了 DSH loader 兼容封装：`window.__ModuleLoader__.load({ id, factory(require) { … } })`，通过外部 `react` 共享运行时；上游 `htcqp802/dsh-knowledge-base` 的 `dsh.client` 字段给出 `platform` 与 `inject` 声明格式（B）。

## 决策（锁定行为，每条由测试或门禁断言）

1. **全仓 TypeScript**：Host、共享契约、客户端与脚本内的算法模块一律 `.ts` / `.tsx`，`strict: true`、`noUncheckedIndexedAccess: true`、`exactOptionalPropertyTypes: true`；`verbatimModuleSyntax: true`。不再使用 `.js` + JSDoc 作为生产源码。仓库门禁用脚本保持 `.mjs`（零依赖、Node 22 可跑），避免门禁本身依赖构建链。
2. **一个 Vite+ 配置，两个构建面**：`vite.config.ts` 从 `vite-plus` 导入 `defineConfig`。
   - `pack` 块构建 Host：入口 `src/index.ts`，只输出 ESM（`format: ['esm']`）与 `.d.ts`，`clean: true`，`external` 包含 `@deepseek-ai/*`、`@deepseek-ai/schemastery` 与 Node 内置模块；产物 `dist/host.js`、`dist/host.d.ts`。
   - `build` 块构建 Client：Vite library mode，入口 `src/client/index.tsx`，只输出 CJS 中间物，`rollupOptions.external` 固定为 `react`、`react-dom`、`react/jsx-runtime`、`react/jsx-dev-runtime`；自定义 Vite 插件 `dshClientLoader()` 把 CJS 块与 CSS 包装为单个 `dist/client.js`（`window.__ModuleLoader__.load({ id: 'dsh-anic-wiki', factory(require) { … } })`），CSS 以带 `data-anic-wiki` 作用域的 `<style>` 注入，不产出独立 CSS 链接。
   - `test` 块使用 Vitest（`environment: 'node'` 默认；`tests/client/**` 用 `// @vitest-environment jsdom`），导入统一来自 `vite-plus/test`。
   - `lint` / `fmt` 使用 Vite+ 内置 Oxlint/Oxfmt；`vp check` 为类型检查 + lint + 格式检查的统一入口。
3. **React 19 只作客户端视图层**：使用宿主共享的 React 19.3（`peerDependencies` 写 `react`/`react-dom` optional peer 且 external，不打包进 `dist/client.js`）；只写函数组件与 hooks，不引入状态管理库、路由库或组件库；组件不得 import `node:*`、`fs`、`path`、`node:sqlite`。客户端只通过同源只读 `/api/anic-wiki/*` 访问 Host 暴露的 DTO。
4. **Host 运行时依赖仍为零**：`dependencies` 为空；运行时所需的 `@deepseek-ai/schemastery`（Config Schema）、`@deepseek-ai/dsh-tools`（`defineTool`）等放 `peerDependencies`（optional）与 `devDependencies`；`@deepseek-ai/cordis` 仅类型引用。构建后的 `dist/host.js` 不内联宿主包；`check-install` 扫描产物 import 验证。
5. **UI 进入 v0.1 范围**：新增 FR-28，交付只读 React 工作台（会话视图页签）：状态与降级、证据检索/片段预览、最近召回 trace、提案清单。写入动作仍只经工具/命令与宿主审批，客户端不提供写入按钮、不直接访问文件系统；无 `webServer` 能力时 UI 不注册且不阻断 Host。
6. **发布物只含 `dist/`**：`exports` 暴露 `.` → `dist/host.js` 与 `./client` → `dist/client.js`，`main`/`types` 指向 `dist/`；`dsh.bundle.patch` 仍为 `cordis.patch.yml`，`dsh.client = { platform: 'web', inject: ['@deepseek-ai/dsh-client-locale', '@deepseek-ai/dsh-client-runtime', '@deepseek-ai/dsh-client-ui-conversation'] }`；`files` 白名单改为 `dist/`、`skills/`、声明与许可文件，不再发布 `lib/`、`commands/`。
7. **包管理器与 Node**：`packageManager: "pnpm@11.25.0"`（Corepack 固定）；`engines.node` 写宿主实际下界 `>=24.22.3`（无上界）；CI 使用 Node 24 + pnpm 锁定版本；本地 Node 22 仅运行零依赖检查脚本，不用于宿主验证。
8. **构建产物必须可验证**：`scripts/check-build.mjs` 校验 `dist/host.js` 命名导出、无 `export default`、无宿主包内联；校验 `dist/client.js` 含 loader 封装与正确 `id`、仅允许的 `require()` 共享模块、无 `node:` 引用、无内联 React 体积阈值；构建产物缺失或过期时 `verify` 失败。

## 被否决的选项

| 选项 | 否决原因 |
| ---- | ---- |
| 继续 `.js` + JSDoc、`node --test` | 类型错误只能在运行时暴露；React/TSX 无法表达；与用户指定技术栈冲突 |
| 独立 `tsdown.config.ts` + 独立 `vitest.config.ts` | Vite+ 明确建议配置集中在 `vite.config.ts`；多份配置会漂移 |
| 用 tsdown 预设生成客户端 loader | 官方预设未公开，外部复刻易随宿主升级失效；Vite library mode + 小封装插件可控且可测 |
| 客户端打包 React 自带运行时 | 违反宿主共享模块约定，会出现双 React 与 JSX runtime 不一致 |
| 引入 UI 组件库 / 路由 / Redux | 超出只读工作台需求，增加包体与安全审计面 |
| 让门禁脚本跑 TS（依赖 tsx/编译） | 门禁必须零依赖可复现；`.mjs` 校验脚本足够 |

## 后果

- 正向：类型安全贯穿 Host/Client/共享 DTO；单一配置入口与统一 CLI；前端测试可用 Vitest + jsdom；构建产物可机器校验；UI 能力与 Host 内核解耦，可在无 Web 环境干净降级。
- 代价：新增 devDependencies（`vite-plus`、`typescript`、`react`、`react-dom`、`@types/react`、`@types/react-dom`、`jsdom`、`@testing-library/react` 等）；`dist/` 成为发布真相，提交/发布前必须重新构建并跑 `check-build`；React 19 与宿主版本联动需在 S5 真机确认。
- 风险缓解：`engines.dsh` 不设上界并用 `host-probe`+`host-matrix` 覆盖能力缺失；客户端 loader 封装有单测与 S5 加载冒烟；`react` 版本放 optional peer 并以宿主共享表为准。
- 上游对照：不照搬 `dsh-knowledge-base` 的全局 CSS 与 class 命名（改用 CSS Modules/作用域前缀），不沿用其 `tsdown` 单独配置与旧 `React 18` peer，不复制 `pdfjs-dist` 进核心依赖。

## 测试映射

- `tests/unit/client-bundle.test.ts`：loader 封装、外部依赖白名单、无内联 React、CSS 作用域。
- `tests/client/workbench.test.tsx`：状态/检索/召回/提案四个视图的渲染、加载态、错误态、降级态。
- `tests/contract/ui-api.test.ts`：`/api/anic-wiki/*` DTO 形状、只读方法限制、路径与错误码。
- `scripts/check-build.mjs`、`scripts/check-install.mjs`、S5-9：产物与包内容、沙箱加载。

## 复核触发点

- DSH 宿主调整客户端模块路径、共享模块表或 React 主版本。
- Vite+ 配置文件结构或 `vp pack`/`vp build`/`vp test` 语义发生破坏性变更。
- 工作台需要写入能力（届时必须重新评审审批接缝与权限边界）。