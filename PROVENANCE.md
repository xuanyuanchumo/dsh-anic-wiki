# PROVENANCE

## 来源与独立实现声明

- 项目：`dsh-anic-wiki`（DSH 双平面知识底座插件）
- 许可证：MIT（见 [LICENSE](LICENSE)）
- 实现方式：基于本仓库 `docs/` 文档集（0.2.0）从零编写 TypeScript/React 源码与零依赖 Node 门禁脚本；**未复制**任何上游项目的源代码。
- 参考来源（均为 MIT）：
  - `chancelu/dsh-llmwiki`：会话驱动 Wiki 编译、自动捕获、提案审批与召回思路。
  - `detpecca/LLM-Wiki`、`@detpecca/dsh-llm-wiki`：Wiki 页面模型与知识编译概念。
  - `htcqp802/dsh-knowledge-base`：来源切块、精确引用检索、证据平面概念。
  - DSH 官方宿主契约与参考插件 `dsh-plugin-git-dev-kb`、`dsh-plugin-dev-kb`：插件结构、`dsh-plugin.json`/`cordis.patch.yml` 元数据、工具与命令命名、发布检查清单。

## 产物

- `dist/host.js`：Host 入口（命名导出 `name`/`apply`/`inject`/`Config`，无默认导出），零运行时依赖，仅 Node 内置模块与动态可选的 `@deepseek-ai/dsh-session`。
- `dist/host.d.ts`：Host 类型声明。
- `dist/client.js`：经 `window.__ModuleLoader__` 封装的只读 React 工作台，仅依赖宿主的 `react`/`react/jsx-runtime`，CSS Modules 内联为 scoped style。

## 发布校验

- 封包前执行 `pnpm run verify`（17 道门禁）与 `node scripts/check-release.mjs --tag vX.Y.Z`。
- 发布 tarball 应附带 `SHA256SUMS`，并以 `npm publish --provenance` 发布。
